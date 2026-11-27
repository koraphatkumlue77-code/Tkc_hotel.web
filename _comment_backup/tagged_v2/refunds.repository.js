import { ApiError } from "../../middleware/errors.js";  // นำเข้าคลาส error ที่มีรหัส HTTP
import { writeAudit } from "../auth/repository.js";  // นำเข้าฟังก์ชันบันทึก AuditLog
import { centsToDecimal, decimalToCents } from "../bookings/money.js";  // นำเข้าตัวแปลงเงิน (สตางค์ ↔ ทศนิยม) กันปัญหาเลขทศนิยมเพี้ยน

export class RefundsRepository {  // คลาสจัดการการคืนเงิน (เก็บเป็นแถวในตาราง Payment)
  constructor(pool) { this.pool = pool; }  // รับ connection pool แล้วเก็บไว้

  async request(paymentId, input, employeeId) {  // พนักงานขอคืนเงินจากการชำระเงินรายการหนึ่ง
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const [rows] = await connection.execute(`/* [REQ-06 / BR-60, BR-61] */SELECT payment_id AS id, booking_id AS bookingId,  -- อ่านการชำระเงินต้นทางที่จะคืน
        transaction_type AS transactionType, direction, status, CAST(amount AS CHAR) AS amount  -- ประเภท ทิศทาง สถานะ และยอดเงิน (แปลงเป็นข้อความ)
        FROM Payment WHERE payment_id = ? FOR UPDATE`, [paymentId]);  // ตามรหัสที่ส่งมา และล็อกแถวไว้
      const source = rows[0];  // แถวการชำระเงินต้นทาง
      if (!source || source.direction !== "IN" || !["VERIFIED","APPROVED","COMPLETED"].includes(source.status)) throw new ApiError(404, "REFUND_SOURCE_NOT_FOUND", "Refundable payment was not found");  // ต้องเป็นเงินเข้า (IN) และตรวจสอบ/อนุมัติ/สำเร็จแล้ว ถ้าไม่ใช่ → 404
      const [[reserved]] = await connection.execute(`/* [REQ-06 / BR-60] */SELECT COALESCE(SUM(amount), 0) AS amount FROM Payment  -- รวมยอดที่ขอคืนไปแล้วจากรายการนี้
        WHERE related_payment_id = ? AND transaction_type = 'REFUND_REQUEST' AND status IN ('PENDING','APPROVED','COMPLETED') FOR UPDATE`, [paymentId]);  // เฉพาะคำขอคืนที่รอ/อนุมัติ/สำเร็จ และล็อกแถว
      const available = decimalToCents(source.amount) - decimalToCents(String(reserved.amount));  // ยอดที่ยังคืนได้ = ยอดจ่ายต้นทาง − ยอดที่ขอคืนไปแล้ว (คิดเป็นสตางค์)
      const amountCents = decimalToCents(input.amount);  // ยอดที่ขอคืนครั้งนี้ (สตางค์)
      if (amountCents > available) throw new ApiError(409, "REFUND_EXCEEDS_AVAILABLE", "Refund exceeds available payment amount", { available: centsToDecimal(Math.max(0, available)) });  // ขอคืนเกินยอดที่เหลือ → 409 พร้อมบอกยอดที่คืนได้
      const [result] = await connection.execute(`/* [REQ-06 / BR-60, BR-61] */INSERT INTO Payment  -- สร้างคำขอคืนเงินเป็นแถวใหม่ใน Payment
        (related_payment_id, booking_id, transaction_type, direction, amount, status,  -- คอลัมน์: อ้างอิงรายการต้นทาง การจอง ประเภท ทิศทาง ยอด สถานะ
         submitted_at, requested_by, requested_at, request_reason)  -- เวลาส่ง ผู้ขอ เวลาขอ และเหตุผล
        VALUES (?, ?, 'REFUND_REQUEST', 'NONE', ?, 'PENDING', CURRENT_TIMESTAMP, ?, CURRENT_TIMESTAMP, ?)`,  // ค่า: ประเภท REFUND_REQUEST ทิศทาง NONE สถานะ PENDING
      [paymentId, source.bookingId, input.amount, employeeId, input.reason]);  // ค่าที่แทน ?
      const response = { id: Number(result.insertId), sourcePaymentId: paymentId, bookingId: Number(source.bookingId), amount: input.amount, status: "PENDING", reason: input.reason };  // สร้าง object ผลลัพธ์ของคำขอคืนเงิน
      await writeAudit(connection, { entityType: "Payment", entityId: response.id, action: "REFUND_REQUESTED", actor: { type: "employee", id: employeeId }, after: response, reason: input.reason });  // บันทึกประวัติการขอคืนเงิน
      return response;  // ส่งคำขอกลับ
    });  // จบ transaction
  }  // จบ method request

  async list({ page, limit }) {  // รายการคำขอคืนเงินทั้งหมด แบบแบ่งหน้า
    const [[count]] = await this.pool.execute("/* [REQ-06 / BR-61] */ SELECT COUNT(*) AS total FROM Payment WHERE transaction_type = 'REFUND_REQUEST'");  // นับจำนวนคำขอคืนเงิน
    const [rows] = await this.pool.execute(`/* [REQ-06 / BR-61] */${REFUND_SELECT} ORDER BY p.created_at DESC, p.payment_id DESC LIMIT ? OFFSET ?`, [limit, (page - 1) * limit]);  // ดึงคำขอคืนเงินเรียงใหม่สุดก่อน
    return { data: rows.map(refundRecord), meta: { page, limit, total: Number(count.total) } };  // แปลงแต่ละแถวแล้วส่งกลับพร้อมข้อมูลการแบ่งหน้า
  }  // จบ method list

  async decide(refundId, decision, input, employeeId) {  // ผู้มีสิทธิ์อนุมัติหรือปฏิเสธคำขอคืนเงิน
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const request = await lockRefund(connection, refundId);  // อ่านและล็อกคำขอคืนเงิน
      if (request.status !== "PENDING") throw new ApiError(409, "REFUND_ALREADY_DECIDED", "Refund was already decided");  // ถ้าตัดสินไปแล้ว (ไม่ใช่ PENDING) → 409
      if (decision === "APPROVED") await connection.execute("/* [REQ-06 / BR-61] */ UPDATE Payment SET status = 'APPROVED', approved_by = ?, approved_at = CURRENT_TIMESTAMP WHERE payment_id = ?", [employeeId, refundId]);  // ถ้าอนุมัติ: เปลี่ยนสถานะเป็น APPROVED พร้อมผู้อนุมัติและเวลา
      else await connection.execute("/* [REQ-06 / BR-61] */ UPDATE Payment SET status = 'REJECTED', approved_by = ?, approved_at = CURRENT_TIMESTAMP, rejection_reason = ? WHERE payment_id = ?", [employeeId, input.reason, refundId]);  // ถ้าปฏิเสธ: เปลี่ยนเป็น REJECTED พร้อมเหตุผล
      const response = { ...request, status: decision, decisionReason: input.reason };  // ข้อมูลหลังตัดสิน
      await writeAudit(connection, { entityType: "Payment", entityId: refundId, action: `REFUND_${decision}`, actor: { type: "employee", id: employeeId }, before: request, after: response, reason: input.reason });  // บันทึกประวัติ (REFUND_APPROVED หรือ REFUND_REJECTED)
      return response;  // ส่งผลลัพธ์กลับ
    });  // จบ transaction
  }  // จบ method decide

  async payout(refundId, input, employeeId) {  // บันทึกการจ่ายเงินคืนจริงให้ลูกค้า
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const [replays] = await connection.execute("/* [REQ-06 / BR-61] */ SELECT payment_id AS id, related_payment_id AS refundId, booking_id AS bookingId, method, CAST(amount AS CHAR) AS amount, status FROM Payment WHERE idempotency_key = ? FOR UPDATE", [input.idempotencyKey]);  // ตรวจว่า idempotency key นี้เคยใช้แล้วหรือยัง (กันกดจ่ายซ้ำ)
      if (replays[0]) {  // ถ้าเคยใช้แล้ว
        const replay = replays[0];  // รายการที่เคยบันทึก
        if (Number(replay.refundId) !== refundId || replay.method !== input.method || replay.status !== "COMPLETED") throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was used for different input");  // ถ้าข้อมูลไม่ตรงกับครั้งก่อน → 409 คีย์ถูกใช้กับข้อมูลอื่น
        return { data: payoutRecord(replay), replayed: true };  // ข้อมูลตรงกัน → ส่งผลเดิมกลับ (ไม่บันทึกซ้ำ)
      }  // จบกรณีเคยใช้คีย์
      const request = await lockRefund(connection, refundId);  // อ่านและล็อกคำขอคืนเงิน
      if (request.status !== "APPROVED") throw new ApiError(409, "REFUND_NOT_APPROVED", "Refund must be approved before payout");  // ต้องอนุมัติก่อนถึงจ่ายได้ → ไม่งั้น 409
      const [existing] = await connection.execute("/* [REQ-06 / BR-60, BR-61] */ SELECT payment_id AS id FROM Payment WHERE transaction_type = 'REFUND_PAYOUT' AND related_payment_id = ? FOR UPDATE", [refundId]);  // ตรวจว่าเคยจ่ายคำขอนี้แล้วหรือยัง
      if (existing[0]) throw new ApiError(409, "REFUND_ALREADY_PAID", "Refund payout was already recorded");  // เคยจ่ายแล้ว → 409
      const [result] = await connection.execute(`/* [REQ-06 / BR-61] */INSERT INTO Payment  -- เพิ่มแถวการจ่ายเงินออก
        (related_payment_id, booking_id, transaction_type, direction, method, amount, status,  -- คอลัมน์: อ้างอิงคำขอ การจอง ประเภท ทิศทาง ช่องทาง ยอด สถานะ
         submitted_at, verified_at, processed_by, processed_at, idempotency_key)  -- เวลาส่ง เวลาตรวจ ผู้จ่าย เวลาจ่าย และ idempotency key
        VALUES (?, ?, 'REFUND_PAYOUT', 'OUT', ?, ?, 'COMPLETED', CURRENT_TIMESTAMP,  -- ค่า: REFUND_PAYOUT ทิศทาง OUT สถานะ COMPLETED
                CURRENT_TIMESTAMP, ?, CURRENT_TIMESTAMP, ?)`,  // เวลาต่างๆ ใช้เวลาปัจจุบัน
      [refundId, request.bookingId, input.method, request.amount, employeeId, input.idempotencyKey]);  // ค่าที่แทน ?
      await connection.execute("/* [REQ-06 / BR-61] */ UPDATE Payment SET status = 'COMPLETED', processed_by = ?, processed_at = CURRENT_TIMESTAMP WHERE payment_id = ?", [employeeId, refundId]);  // เปลี่ยนคำขอคืนเงินเป็น COMPLETED
      const data = { id: Number(result.insertId), refundId, bookingId: request.bookingId, method: input.method, amount: request.amount, status: "COMPLETED" };  // ข้อมูลการจ่ายเงินคืน
      await writeAudit(connection, { entityType: "Payment", entityId: data.id, action: "REFUND_PAID", actor: { type: "employee", id: employeeId }, after: data });  // บันทึกประวัติการจ่ายเงินคืน
      return { data, replayed: false };  // ส่งผลลัพธ์ (ไม่ใช่การเรียกซ้ำ)
    });  // จบ transaction
  }  // จบ method payout

  async #transaction(work) {  // ตัวช่วยเปิด transaction (private)
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try { await connection.beginTransaction(); const result = await work(connection); await connection.commit(); return result; }  // เริ่ม transaction → รันงาน → commit → ส่งผลกลับ
    catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      if (["ER_DUP_ENTRY", "ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT"].includes(error?.code)) {  // ถ้าเป็นข้อมูลซ้ำ/deadlock/รอล็อกนานเกิน
        throw new ApiError(409, "REFUND_CONFLICT", "Refund operation conflicts with an existing record");  // แปลงเป็น 409 ข้อมูลชนกัน
      }  // จบเงื่อนไข
      throw error;  // error อื่นส่งต่อ
    }  // จบ catch
    finally { connection.release(); }  // คืน connection เสมอ
  }  // จบ #transaction
}  // จบคลาส RefundsRepository

const REFUND_SELECT = `SELECT p.payment_id AS id, p.related_payment_id AS sourcePaymentId,  -- SQL ที่ใช้ซ้ำ: เลือกคำขอคืนเงิน
  p.booking_id AS bookingId, CAST(p.amount AS CHAR) AS amount, p.status,  -- การจอง ยอดเงิน และสถานะ
  p.request_reason AS reason, p.requested_at AS requestedAt, p.approved_at AS approvedAt,  -- เหตุผล เวลาขอ และเวลาอนุมัติ
  p.rejection_reason AS rejectionReason FROM Payment p WHERE p.transaction_type = 'REFUND_REQUEST'`;  // เหตุผลที่ปฏิเสธ เฉพาะแถว REFUND_REQUEST
async function lockRefund(connection, id) { const [rows] = await connection.execute(`/* [REQ-06 / BR-61] */${REFUND_SELECT} AND p.payment_id = ? FOR UPDATE`, [id]); if (!rows[0]) throw new ApiError(404, "REFUND_NOT_FOUND", "Refund request was not found"); return refundRecord(rows[0]); }  // อ่านคำขอคืนเงินตามรหัสพร้อมล็อก ถ้าไม่เจอ → 404
function refundRecord(row) { return { ...row, id: Number(row.id), sourcePaymentId: Number(row.sourcePaymentId), bookingId: Number(row.bookingId) }; }  // แปลงแถวคำขอคืนเงิน (รหัสต่างๆ เป็น number)
function payoutRecord(row) { return { id: Number(row.id), refundId: Number(row.refundId), bookingId: Number(row.bookingId), method: row.method, amount: row.amount, status: row.status }; }  // แปลงแถวการจ่ายเงินคืนให้อยู่ในรูปผลลัพธ์
