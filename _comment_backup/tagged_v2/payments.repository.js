import { ApiError } from "../../middleware/errors.js";  // นำเข้าคลาส error ที่มีรหัส HTTP
import { writeAudit } from "../auth/repository.js";  // นำเข้าฟังก์ชันบันทึก AuditLog
import { centsToDecimal, decimalToCents, percentageOfCents } from "../bookings/money.js";  // นำเข้าตัวแปลงเงิน และตัวคิดเปอร์เซ็นต์ของเงิน

export class PaymentsRepository {  // คลาสจัดการการชำระเงิน (ตาราง Payment) — ลูกค้าส่งสลิป บัญชีตรวจ รับเงินหน้าเคาน์เตอร์ ปิดยอดตอนเช็คเอาต์
  constructor(pool) {  // รับ connection pool
    this.pool = pool;  // เก็บ pool ไว้ใช้ยิง query
  }  // จบ constructor

  async submitInitialProof({ bookingId, customerId, idempotencyKey, proofReference }) {  // ลูกค้าส่งหลักฐานการโอนเงินครั้งแรก
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction
      const typeIds = await bookingTypeIds(connection, bookingId, customerId);  // หาประเภทห้องทั้งหมดในการจองนี้
      if (typeIds.length === 0) throw notFound();  // ไม่พบ (ไม่ใช่การจองของลูกค้าคนนี้) → 404
      await lockInventory(connection, typeIds);  // ล็อกประเภทห้องตามลำดับ (กัน deadlock กับการจองอื่น)
      const booking = await lockOwnedBooking(connection, bookingId, customerId);  // ล็อกการจองของลูกค้าคนนี้
      if (!booking) throw notFound();  // ไม่พบ → 404
      const expected = expectedInitialPayment(booking);  // คำนวณยอดที่ต้องจ่าย (มัดจำหรือเต็มจำนวน)

      const [replayRows] = await connection.execute(`/* [REQ-05 / BR-36] */  -- ตรวจว่า idempotency key นี้เคยใช้แล้วหรือยัง
        SELECT payment_id AS id, booking_id AS bookingId,  -- รหัสการชำระ และการจอง
               related_payment_id AS relatedPaymentId,  -- รายการที่อ้างอิง
               transaction_type AS transactionType,  -- ประเภทการชำระ
               CAST(amount AS CHAR) AS amount, status,  -- ยอดเงิน และสถานะ
               proof_reference AS proofReference, submitted_at AS submittedAt  -- หลักฐาน และเวลาส่ง
        FROM Payment WHERE idempotency_key = ? FOR UPDATE  -- ตาม key และล็อก
      `, [idempotencyKey]);  // ค่าที่แทน ?
      if (replayRows[0]) {  // ถ้าเคยส่งด้วย key นี้แล้ว
        const replay = paymentRecord(replayRows[0]);  // แปลงข้อมูลเดิม
        validateReplay(replay, { bookingId, relatedPaymentId: null, ...expected });  // ตรวจว่าข้อมูลตรงกับครั้งก่อน ไม่งั้น error
        await connection.commit();  // ยืนยัน transaction
        return { payment: replay, replayed: true };  // ส่งผลเดิมกลับ (ไม่สร้างซ้ำ)
      }  // จบกรณีส่งซ้ำ

      if (booking.status !== "PENDING_PAYMENT") {  // การจองต้องอยู่ในสถานะรอชำระ
        throw new ApiError(409, "BOOKING_PAYMENT_STATE_INVALID", "Booking is not waiting for payment proof");  // ไม่งั้นตอบ 409
      }  // จบเงื่อนไข
      if (!booking.holdActive) {  // ถ้าหมดเวลาถือห้องแล้ว
        throw new ApiError(409, "BOOKING_HOLD_EXPIRED", "Booking payment hold has expired");  // ตอบ 409
      }  // จบเงื่อนไข
      const [result] = await connection.execute(`/* [REQ-05 / BR-15, BR-34, BR-36] */  -- บันทึกการชำระใหม่
        INSERT INTO Payment  -- ลงตาราง Payment
          (booking_id, transaction_type, direction, method, amount, status,  -- คอลัมน์ การจอง ประเภท ทิศทาง ช่องทาง ยอด สถานะ
           proof_reference, submitted_at, idempotency_key)  -- หลักฐาน เวลาส่ง และ key
        VALUES (?, ?, 'IN', 'BANK_TRANSFER', ?, 'SUBMITTED', ?, CURRENT_TIMESTAMP, ?)  -- เงินเข้า (IN) ผ่านการโอน สถานะ SUBMITTED
      `, [bookingId, expected.transactionType, expected.amount, proofReference, idempotencyKey]);  // ค่าที่แทน ?
      await connection.execute(`/* [REQ-05 / BR-36, BR-37] */  -- เปลี่ยนสถานะการจอง
        UPDATE Booking  -- ตาราง Booking
        SET status = 'PAYMENT_REVIEW', status_changed_at = CURRENT_TIMESTAMP,  -- เป็น PAYMENT_REVIEW (รอบัญชีตรวจ)
            hold_expires_at = NULL  -- ยกเลิกเวลาหมดการถือห้อง (ห้องถูกถือไว้ระหว่างตรวจ)
        WHERE booking_id = ?  -- ตามรหัสการจอง
      `, [bookingId]);  // ค่าที่แทน ?
      const payment = {  // ข้อมูลการชำระที่สร้าง
        id: Number(result.insertId),  // รหัสการชำระ
        bookingId,  // รหัสการจอง
        transactionType: expected.transactionType,  // ประเภท
        amount: expected.amount,  // ยอดเงิน
        status: "SUBMITTED",  // สถานะ
        proofReference  // หลักฐาน
      };  // จบ object
      await writeAudit(connection, {  // บันทึกประวัติการส่งหลักฐาน
        entityType: "Payment",  // ประเภทข้อมูล
        entityId: payment.id,  // รหัสการชำระ
        action: "PAYMENT_SUBMITTED",  // การกระทำ
        actor: { type: "customer", id: customerId },  // ผู้ทำคือลูกค้า
        after: payment  // ข้อมูลที่ส่ง
      });  // จบ writeAudit
      await writeAudit(connection, {  // บันทึกประวัติการเปลี่ยนสถานะการจอง
        entityType: "Booking",  // ประเภทข้อมูล
        entityId: bookingId,  // รหัสการจอง
        action: "PAYMENT_REVIEW_STARTED",  // การกระทำ
        actor: { type: "customer", id: customerId },  // ผู้ทำคือลูกค้า
        before: { status: booking.status },  // สถานะก่อน
        after: { status: "PAYMENT_REVIEW", paymentId: payment.id }  // สถานะหลัง
      });  // จบ writeAudit
      await connection.commit();  // ยืนยัน transaction
      return { payment, replayed: false };  // ส่งผลกลับ
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      if (error?.code === "ER_DUP_ENTRY") {  // ถ้า key ซ้ำ (UNIQUE)
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was already used");  // ตอบ 409
      }  // จบเงื่อนไข
      throw error;  // error อื่นส่งต่อ
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection
    }
  }  // จบ method submitInitialProof

  async resubmitProof({ bookingId, customerId, idempotencyKey, proofReference }) {  // ลูกค้าส่งหลักฐานใหม่หลังถูกปฏิเสธ
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction
      const typeIds = await bookingTypeIds(connection, bookingId, customerId);  // หาประเภทห้องในการจอง
      if (typeIds.length === 0) throw notFound();  // ไม่พบ → 404
      await lockInventory(connection, typeIds);  // ล็อกประเภทห้อง
      const booking = await lockOwnedBooking(connection, bookingId, customerId);  // ล็อกการจอง
      if (!booking) throw notFound();  // ไม่พบ → 404
      const expected = expectedInitialPayment(booking);  // คำนวณยอดที่ต้องจ่าย
      const [rejectedRows] = await connection.execute(`/* [REQ-05 / BR-36, BR-38] */  -- หาการชำระล่าสุดที่ถูกปฏิเสธ
        SELECT payment_id AS id  -- รหัส
        FROM Payment  -- จากตาราง Payment
        WHERE booking_id = ? AND status = 'REJECTED'  -- ของการจองนี้ สถานะ REJECTED
        ORDER BY payment_id DESC LIMIT 1 FOR UPDATE  -- ล่าสุด 1 แถว และล็อก
      `, [bookingId]);  // ค่าที่แทน ?
      const rejected = rejectedRows[0];  // แถวที่ถูกปฏิเสธ
      if (!rejected) {  // ถ้าไม่มี
        throw new ApiError(409, "PAYMENT_REJECTION_REQUIRED", "No rejected proof is available for replacement");  // ตอบ 409 ไม่มีหลักฐานที่ต้องส่งใหม่
      }  // จบเงื่อนไข
      const [replayRows] = await connection.execute(`/* [REQ-05 / BR-36] */  -- ตรวจ idempotency key
        SELECT payment_id AS id, booking_id AS bookingId,  -- รหัส และการจอง
               related_payment_id AS relatedPaymentId,  -- รายการที่อ้างอิง
               transaction_type AS transactionType,  -- ประเภท
               CAST(amount AS CHAR) AS amount, status,  -- ยอด และสถานะ
               proof_reference AS proofReference, submitted_at AS submittedAt  -- หลักฐาน และเวลาส่ง
        FROM Payment WHERE idempotency_key = ? FOR UPDATE  -- ตาม key และล็อก
      `, [idempotencyKey]);  // ค่าที่แทน ?
      if (replayRows[0]) {  // ถ้าเคยส่งแล้ว
        const replay = paymentRecord(replayRows[0]);  // แปลงข้อมูลเดิม
        validateReplay(replay, {  // ตรวจว่าข้อมูลตรงกัน
          bookingId,  // การจองเดียวกัน
          relatedPaymentId: Number(rejected.id),  // อ้างอิงรายการที่ถูกปฏิเสธเดียวกัน
          ...expected  // ประเภทและยอดเดียวกัน
        });  // จบการตรวจ
        await connection.commit();  // ยืนยัน transaction
        return { payment: replay, replayed: true };  // ส่งผลเดิมกลับ
      }  // จบกรณีส่งซ้ำ
      if (booking.status !== "PENDING_PAYMENT") {  // การจองต้องรอชำระ
        throw new ApiError(409, "BOOKING_PAYMENT_STATE_INVALID", "Booking is not waiting for replacement proof");  // ไม่งั้นตอบ 409
      }  // จบเงื่อนไข
      if (!booking.holdActive) {  // ถ้าหมดเวลาส่งใหม่แล้ว
        throw new ApiError(409, "BOOKING_HOLD_EXPIRED", "Replacement proof window has expired");  // ตอบ 409
      }  // จบเงื่อนไข
      const [result] = await connection.execute(`/* [REQ-05 / BR-15, BR-16, BR-36] */  -- บันทึกการชำระใหม่
        INSERT INTO Payment  -- ลงตาราง Payment
          (related_payment_id, booking_id, transaction_type, direction, method,  -- คอลัมน์ อ้างอิงรายการเดิม การจอง ประเภท ทิศทาง ช่องทาง
           amount, status, proof_reference, submitted_at, idempotency_key)  -- ยอด สถานะ หลักฐาน เวลาส่ง key
        VALUES (?, ?, ?, 'IN', 'BANK_TRANSFER', ?, 'SUBMITTED', ?, CURRENT_TIMESTAMP, ?)  -- เงินเข้าผ่านการโอน สถานะ SUBMITTED
      `, [  // ค่าที่แทน ?
        rejected.id,  // รายการที่ถูกปฏิเสธ
        bookingId,  // การจอง
        expected.transactionType,  // ประเภท
        expected.amount,  // ยอด
        proofReference,  // หลักฐาน
        idempotencyKey  // key
      ]);  // จบ array
      await connection.execute(`/* [REQ-05 / BR-36] */  -- เปลี่ยนสถานะการจอง
        UPDATE Booking  -- ตาราง Booking
        SET status = 'PAYMENT_REVIEW', status_changed_at = CURRENT_TIMESTAMP,  -- เป็น PAYMENT_REVIEW
            hold_expires_at = NULL  -- ยกเลิกเวลาหมดการถือห้อง
        WHERE booking_id = ?  -- ตามรหัสการจอง
      `, [bookingId]);  // ค่าที่แทน ?
      const payment = {  // ข้อมูลการชำระใหม่
        id: Number(result.insertId),  // รหัส
        relatedPaymentId: Number(rejected.id),  // อ้างอิงรายการเดิม
        bookingId,  // การจอง
        transactionType: expected.transactionType,  // ประเภท
        amount: expected.amount,  // ยอด
        status: "SUBMITTED",  // สถานะ
        proofReference  // หลักฐาน
      };  // จบ object
      await writeAudit(connection, {  // บันทึกประวัติการส่งใหม่
        entityType: "Payment",  // ประเภทข้อมูล
        entityId: payment.id,  // รหัส
        action: "PAYMENT_RESUBMITTED",  // การกระทำ
        actor: { type: "customer", id: customerId },  // ผู้ทำคือลูกค้า
        after: payment  // ข้อมูลที่ส่ง
      });  // จบ writeAudit
      await writeAudit(connection, {  // บันทึกประวัติการจอง
        entityType: "Booking",  // ประเภทข้อมูล
        entityId: bookingId,  // รหัสการจอง
        action: "PAYMENT_REVIEW_RESTARTED",  // การกระทำ
        actor: { type: "customer", id: customerId },  // ผู้ทำ
        before: { status: booking.status },  // สถานะก่อน
        after: { status: "PAYMENT_REVIEW", paymentId: payment.id }  // สถานะหลัง
      });  // จบ writeAudit
      await connection.commit();  // ยืนยัน transaction
      return { payment, replayed: false };  // ส่งผลกลับ
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      if (error?.code === "ER_DUP_ENTRY") {  // ถ้า key ซ้ำ
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was already used");  // ตอบ 409
      }  // จบเงื่อนไข
      throw error;  // error อื่นส่งต่อ
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection
    }
  }  // จบ method resubmitProof

  async listAccounting({ page, limit, status }) {  // รายการการชำระทั้งหมดสำหรับฝ่ายบัญชี (กรองตามสถานะได้)
    const where = status ? "WHERE p.status = ?" : "";  // ถ้ากรองสถานะให้ใส่ WHERE
    const values = status ? [status] : [];  // ค่าที่แทน ?
    const [[countRow]] = await this.pool.execute(  // นับจำนวนทั้งหมด
      `/* [REQ-05 / BR-15] */SELECT COUNT(*) AS total FROM Payment p ${where}`,  // SQL นับการชำระ
      values  // ค่าที่แทน ?
    );  // จบ query
    const [rows] = await this.pool.execute(`/* [REQ-05 / BR-15] */  -- ดึงรายการ
      ${accountingSelect()}  -- SQL ส่วนต้นสำหรับบัญชี
      ${where}  -- เงื่อนไขกรอง
      ORDER BY p.submitted_at DESC, p.payment_id DESC  -- เรียงล่าสุดก่อน
      LIMIT ? OFFSET ?  -- แบ่งหน้า
    `, [...values, limit, (page - 1) * limit]);  // ค่าที่แทน ?
    return {  // ส่งผลกลับ
      data: rows.map(accountingRecord),  // แปลงแต่ละแถว
      meta: { page, limit, total: Number(countRow.total) }  // ข้อมูลการแบ่งหน้า
    };  // จบ object
  }  // จบ method listAccounting

  async getAccounting(paymentId) {  // อ่านการชำระ 1 รายการสำหรับบัญชี
    const [rows] = await this.pool.execute(`/* [REQ-05 / BR-15] */  -- ยิง query
      ${accountingSelect()}  -- SQL ส่วนต้นสำหรับบัญชี
      WHERE p.payment_id = ? LIMIT 1  -- ตามรหัสการชำระ
    `, [paymentId]);  // ค่าที่แทน ?
    if (!rows[0]) throw new ApiError(404, "PAYMENT_NOT_FOUND", "Payment was not found");  // ไม่พบ → 404
    return accountingRecord(rows[0]);  // แปลงแล้วส่งกลับ
  }  // จบ method getAccounting

  async getProofAccess(paymentId) {  // อ่านข้อมูลหลักฐาน (ใช้ตรวจสิทธิ์ก่อนเปิดไฟล์สลิป)
    const [rows] = await this.pool.execute(`/* [REQ-05 / BR-36] */  -- ยิง query
      SELECT p.proof_reference AS proofReference, b.customer_id AS customerId  -- ที่อยู่ไฟล์หลักฐาน และเจ้าของการจอง
      FROM Payment p JOIN Booking b ON b.booking_id = p.booking_id  -- จาก Payment เชื่อม Booking
      WHERE p.payment_id = ? AND p.proof_reference IS NOT NULL LIMIT 1  -- ตามรหัส ที่มีหลักฐาน
    `, [paymentId]);  // ค่าที่แทน ?
    if (!rows[0]) return null;  // ไม่พบส่ง null
    return { ...rows[0], customerId: Number(rows[0].customerId) };  // แปลงรหัสลูกค้าเป็น number
  }  // จบ method getProofAccess

  async decide({ paymentId, employeeId, decision, reason }) {  // ฝ่ายบัญชีตรวจหลักฐาน: VERIFIED (ผ่าน) หรือ REJECTED (ไม่ผ่าน)
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction
      const [references] = await connection.execute(  // หาการจองของการชำระนี้ก่อน (ยังไม่ล็อก)
        "/* [REQ-05 / BR-36] */ SELECT booking_id AS bookingId FROM Payment WHERE payment_id = ? LIMIT 1",  // SQL หา booking_id จากรหัสการชำระ
        [paymentId]  // ค่าที่แทน ?
      );  // จบ query
      if (!references[0]) throw new ApiError(404, "PAYMENT_NOT_FOUND", "Payment was not found");  // ไม่พบ → 404
      const bookingId = Number(references[0].bookingId);  // รหัสการจอง
      const [bookingRows] = await connection.execute(`/* [REQ-05 / BR-36] */  -- ล็อกการจองก่อน (ลำดับ Booking → Payment กัน deadlock)
        SELECT booking_id AS id, status, hold_expires_at AS holdExpiresAt  -- รหัส สถานะ และเวลาหมดการถือห้อง
        FROM Booking WHERE booking_id = ? FOR UPDATE  -- ตามรหัส และล็อก
      `, [bookingId]);  // ค่าที่แทน ?
      const booking = bookingRows[0];  // แถวการจอง
      const [paymentRows] = await connection.execute(`/* [REQ-05 / BR-36] */  -- ล็อกการชำระ
        SELECT payment_id AS id, transaction_type AS transactionType,  -- รหัส และประเภท
               status, verified_by AS verifiedBy,  -- สถานะ และผู้ตรวจ
               verified_at AS verifiedAt, rejection_reason AS rejectionReason  -- เวลาตรวจ และเหตุผลที่ปฏิเสธ
        FROM Payment WHERE payment_id = ? FOR UPDATE  -- ตามรหัส และล็อก
      `, [paymentId]);  // ค่าที่แทน ?
      const payment = paymentRows[0];  // แถวการชำระ
      if (!payment) throw new ApiError(404, "PAYMENT_NOT_FOUND", "Payment was not found");  // ไม่พบ → 404
      if (payment.status === decision) {  // ถ้าตัดสินแบบเดียวกันไปแล้ว
        await connection.commit();  // ยืนยัน transaction
        return {  // ส่งผลเดิมกลับ
          data: decisionResponse(paymentId, bookingId, payment, booking),  // ข้อมูลผลการตัดสิน
          replayed: true  // เป็นการทำซ้ำ
        };  // จบ object
      }  // จบเงื่อนไข
      const staySettlement = ["BALANCE", "SERVICE_PAYMENT"].includes(payment.transactionType)  // เป็นการจ่ายยอดคงเหลือ/ค่าบริการ
        && ["CHECKED_IN", "CHECKED_OUT"].includes(booking.status);  // ระหว่างหรือหลังเข้าพัก
      const cancelledBookingPayment = booking.status === "CANCELLED"  // เป็นการชำระของการจองที่ถูกยกเลิก
        && ["PAYMENT", "DEPOSIT", "FULL_PAYMENT"].includes(payment.transactionType);  // ประเภทชำระค่าจอง
      const shouldTransitionBooking = !staySettlement && !cancelledBookingPayment;  // เปลี่ยนสถานะการจองเฉพาะกรณีปกติ
      if (payment.status !== "SUBMITTED"  // ถ้าการชำระไม่ได้รอตรวจ
          || (!staySettlement && !cancelledBookingPayment && booking.status !== "PAYMENT_REVIEW")) {  // หรือกรณีปกติแต่การจองไม่ได้รอตรวจ
        throw new ApiError(409, "PAYMENT_DECISION_CONFLICT", "Payment has already been decided");  // ตอบ 409 ตัดสินไปแล้ว
      }  // จบเงื่อนไข

      if (decision === "VERIFIED") {  // ถ้าผ่าน
        await connection.execute(`/* [REQ-05 / BR-36] */  -- อัปเดตการชำระ
          UPDATE Payment  -- ตาราง Payment
          SET status = 'VERIFIED', verified_by = ?, verified_at = CURRENT_TIMESTAMP  -- สถานะ VERIFIED ผู้ตรวจ และเวลาตรวจ
          WHERE payment_id = ?  -- ตามรหัส
        `, [employeeId, paymentId]);  // ค่าที่แทน ?
        if (shouldTransitionBooking) {  // ถ้าต้องเปลี่ยนสถานะการจอง
          await connection.execute(`/* [REQ-05 / BR-36] */  -- อัปเดตการจอง
            UPDATE Booking  -- ตาราง Booking
            SET status = 'CONFIRMED', status_changed_at = CURRENT_TIMESTAMP,  -- สถานะ CONFIRMED (ยืนยันการจอง)
                status_changed_by = ?, hold_expires_at = NULL  -- ผู้เปลี่ยน และยกเลิกเวลาหมดการถือ
            WHERE booking_id = ?  -- ตามรหัส
          `, [employeeId, bookingId]);  // ค่าที่แทน ?
        }  // จบเงื่อนไข
      } else {  // ถ้าไม่ผ่าน
        await connection.execute(`/* [REQ-05 / BR-36] */  -- อัปเดตการชำระ
          UPDATE Payment  -- ตาราง Payment
          SET status = 'REJECTED', verified_by = ?, verified_at = CURRENT_TIMESTAMP,  -- สถานะ REJECTED ผู้ตรวจ และเวลา
              rejection_reason = ?  -- เหตุผลที่ปฏิเสธ
          WHERE payment_id = ?  -- ตามรหัส
        `, [employeeId, reason, paymentId]);  // ค่าที่แทน ?
        if (shouldTransitionBooking) {  // ถ้าต้องเปลี่ยนสถานะการจอง
          await connection.execute(`/* [REQ-05 / BR-38] */  -- อัปเดตการจอง
            UPDATE Booking  -- ตาราง Booking
            SET status = 'PENDING_PAYMENT', status_changed_at = CURRENT_TIMESTAMP,  -- กลับเป็น PENDING_PAYMENT
                status_changed_by = ?,  -- ผู้เปลี่ยน
                hold_expires_at = DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 30 MINUTE)  -- ให้เวลาส่งหลักฐานใหม่ 30 นาที
            WHERE booking_id = ?  -- ตามรหัส
          `, [employeeId, bookingId]);  // ค่าที่แทน ?
        }  // จบเงื่อนไข
      }  // จบ if/else
      const [[afterPayment]] = await connection.execute(`/* [REQ-05 / BR-36] */  -- อ่านการชำระหลังแก้
        SELECT payment_id AS id, status, verified_by AS verifiedBy,  -- รหัส สถานะ ผู้ตรวจ
               verified_at AS verifiedAt, rejection_reason AS rejectionReason  -- เวลาตรวจ และเหตุผล
        FROM Payment WHERE payment_id = ?  -- ตามรหัส
      `, [paymentId]);  // ค่าที่แทน ?
      const [[afterBooking]] = await connection.execute(`/* [REQ-05 / BR-36] */  -- อ่านการจองหลังแก้
        SELECT booking_id AS id, status, hold_expires_at AS holdExpiresAt  -- รหัส สถานะ เวลาหมดการถือ
        FROM Booking WHERE booking_id = ?  -- ตามรหัส
      `, [bookingId]);  // ค่าที่แทน ?
      await writeAudit(connection, {  // บันทึกประวัติการตัดสิน
        entityType: "Payment",  // ประเภทข้อมูล
        entityId: paymentId,  // รหัสการชำระ
        action: decision === "VERIFIED" ? "PAYMENT_VERIFIED" : "PAYMENT_REJECTED",  // ผ่าน หรือ ไม่ผ่าน
        actor: { type: "employee", id: employeeId },  // พนักงานบัญชี
        before: { status: payment.status },  // สถานะก่อน
        after: { status: afterPayment.status },  // สถานะหลัง
        reason  // เหตุผล
      });  // จบ writeAudit
      if (shouldTransitionBooking) {  // ถ้าเปลี่ยนสถานะการจอง
        await writeAudit(connection, {  // บันทึกประวัติการจอง
          entityType: "Booking",  // ประเภทข้อมูล
          entityId: bookingId,  // รหัสการจอง
          action: decision === "VERIFIED" ? "BOOKING_CONFIRMED" : "PAYMENT_RETRY_OPENED",  // ยืนยันการจอง หรือ เปิดให้ส่งใหม่
          actor: { type: "employee", id: employeeId },  // พนักงานบัญชี
          before: { status: booking.status },  // สถานะก่อน
          after: { status: afterBooking.status, holdExpiresAt: afterBooking.holdExpiresAt },  // สถานะหลัง และเวลาหมดการถือ
          reason  // เหตุผล
        });  // จบ writeAudit
      } else if (cancelledBookingPayment) {  // ถ้าเป็นการชำระของการจองที่ถูกยกเลิก
        await writeAudit(connection, {  // บันทึกประวัติ
          entityType: "Booking",  // ประเภทข้อมูล
          entityId: bookingId,  // รหัสการจอง
          action: decision === "VERIFIED"  // ชื่อการกระทำตามผล
            ? "CANCELLED_BOOKING_PAYMENT_VERIFIED"  // ผ่าน
            : "CANCELLED_BOOKING_PAYMENT_REJECTED",  // ไม่ผ่าน
          actor: { type: "employee", id: employeeId },  // พนักงานบัญชี
          before: { status: "CANCELLED", paymentStatus: payment.status },  // ก่อน: ยังยกเลิก + สถานะชำระเดิม
          after: { status: "CANCELLED", paymentStatus: afterPayment.status },  // หลัง: ยังยกเลิก + สถานะชำระใหม่
          reason  // เหตุผล
        });  // จบ writeAudit
      }  // จบ if/else
      await connection.commit();  // ยืนยัน transaction
      return {  // ส่งผลกลับ
        data: decisionResponse(paymentId, bookingId, afterPayment, afterBooking),  // ข้อมูลผลการตัดสิน
        replayed: false  // ไม่ใช่การทำซ้ำ
      };  // จบ object
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      throw error;  // ส่ง error ต่อ
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection
    }
  }  // จบ method decide

  async recordReceipt({ bookingId, employeeId, amount, method, idempotencyKey }) {  // พนักงานรับเงินที่เคาน์เตอร์ (เงินสด/บัตร)
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction
      const [bookingRows] = await connection.execute(`/* [REQ-05 / BR-35] */  -- อ่านการจอง
        SELECT booking_id AS id, status, channel,  -- รหัส สถานะ ช่องทาง
               CAST(total_snapshot AS CHAR) AS total  -- ยอดรวม
        FROM Booking WHERE booking_id = ? FOR UPDATE  -- ตามรหัส และล็อก
      `, [bookingId]);  // ค่าที่แทน ?
      const booking = bookingRows[0];  // แถวการจอง
      if (!booking) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");  // ไม่พบ → 404
      const [replayRows] = await connection.execute(`/* [REQ-05 / BR-16] */  -- ตรวจ idempotency key
        SELECT payment_id AS id, booking_id AS bookingId,  -- รหัส และการจอง
               transaction_type AS transactionType, method,  -- ประเภท และช่องทาง
               CAST(amount AS CHAR) AS amount, status,  -- ยอด และสถานะ
               submitted_at AS submittedAt, verified_at AS verifiedAt  -- เวลาส่ง และเวลาตรวจ
        FROM Payment WHERE idempotency_key = ? FOR UPDATE  -- ตาม key และล็อก
      `, [idempotencyKey]);  // ค่าที่แทน ?
      const paidCents = await acceptedIncomingCents(connection, bookingId);  // ยอดที่จ่ายแล้ว (สตางค์)
      const totalCents = decimalToCents(booking.total);  // ยอดรวม (สตางค์)
      if (replayRows[0]) {  // ถ้าเคยบันทึกด้วย key นี้
        const replay = receiptRecord(replayRows[0], totalCents, paidCents);  // แปลงข้อมูลเดิม
        if (replay.bookingId !== bookingId || replay.amount !== centsToDecimal(decimalToCents(amount))  // ถ้าการจองหรือยอดไม่ตรง
            || replay.method !== method || replay.status !== "VERIFIED"  // หรือช่องทาง/สถานะไม่ตรง
            || !["BALANCE", "FULL_PAYMENT"].includes(replay.transactionType)) {  // หรือประเภทไม่ใช่ยอดคงเหลือ/จ่ายเต็ม
          throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was used for different payment input");  // ตอบ 409 key ถูกใช้กับข้อมูลอื่น
        }  // จบเงื่อนไข
        await connection.commit();  // ยืนยัน transaction
        return { payment: replay, replayed: true };  // ส่งผลเดิมกลับ
      }  // จบกรณีซ้ำ
      if (!["CONFIRMED", "LATE_ARRIVAL", "CHECKED_IN"].includes(booking.status)) {  // รับเงินได้เฉพาะยืนยันแล้ว แจ้งมาสาย หรือเช็คอินแล้ว
        throw new ApiError(409, "BOOKING_PAYMENT_STATE_INVALID", "Booking cannot receive a payment in its current state");  // ไม่งั้นตอบ 409
      }  // จบเงื่อนไข
      const amountCents = decimalToCents(amount);  // ยอดที่รับ (สตางค์)
      const outstandingCents = Math.max(0, totalCents - paidCents);  // ยอดค้างชำระ
      if (amountCents > outstandingCents) {  // ถ้ารับเกินยอดค้าง
        throw new ApiError(409, "PAYMENT_EXCEEDS_OUTSTANDING", "Payment exceeds the booking outstanding amount");  // ตอบ 409
      }  // จบเงื่อนไข
      const transactionType = booking.channel === "WALK_IN"  // ประเภท: Walk-in ที่
        && paidCents === 0 && amountCents === totalCents  // ยังไม่เคยจ่ายและจ่ายครบในครั้งเดียว
        ? "FULL_PAYMENT"  // เป็น FULL_PAYMENT
        : "BALANCE";  // นอกนั้นเป็น BALANCE
      const normalizedAmount = centsToDecimal(amountCents);  // ยอดในรูปทศนิยม
      const [result] = await connection.execute(`/* [REQ-05 / BR-15, BR-16, BR-35] */  -- บันทึกการรับเงิน
        INSERT INTO Payment  -- ลงตาราง Payment
          (booking_id, transaction_type, direction, verified_by, method, amount,  -- คอลัมน์ การจอง ประเภท ทิศทาง ผู้ตรวจ ช่องทาง ยอด
           status, submitted_at, verified_at, idempotency_key)  -- สถานะ เวลาส่ง เวลาตรวจ key
        VALUES (?, ?, 'IN', ?, ?, ?, 'VERIFIED', CURRENT_TIMESTAMP,  -- เงินเข้า สถานะ VERIFIED ทันที (พนักงานรับเอง)
                CURRENT_TIMESTAMP, ?)  -- เวลาตรวจ และ key
      `, [bookingId, transactionType, employeeId, method, normalizedAmount, idempotencyKey]);  // ค่าที่แทน ?
      const payment = {  // ข้อมูลการชำระ
        id: Number(result.insertId),  // รหัส
        bookingId,  // การจอง
        transactionType,  // ประเภท
        method,  // ช่องทาง
        amount: normalizedAmount,  // ยอด
        status: "VERIFIED",  // สถานะ
        outstanding: centsToDecimal(outstandingCents - amountCents)  // ยอดค้างหลังรับเงิน
      };  // จบ object
      await writeAudit(connection, {  // บันทึกประวัติ
        entityType: "Payment",  // ประเภทข้อมูล
        entityId: payment.id,  // รหัส
        action: "PAYMENT_RECEIVED",  // การกระทำ
        actor: { type: "employee", id: employeeId },  // พนักงาน
        after: payment  // ข้อมูล
      });  // จบ writeAudit
      await connection.commit();  // ยืนยัน transaction
      return { payment, replayed: false };  // ส่งผลกลับ
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      if (error?.code === "ER_DUP_ENTRY") {  // ถ้า key ซ้ำ
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was already used");  // ตอบ 409
      }  // จบเงื่อนไข
      throw error;  // error อื่นส่งต่อ
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection
    }
  }  // จบ method recordReceipt

  async previewSettlement({ bookingCode, action }) {  // ดูยอดก่อนเช็คอิน/เช็คเอาต์ จากรหัสการจอง
    const [rows] = await this.pool.execute(`/* [REQ-07 / BR-13, REQ-05 / BR-35] */${settlementSelect()}  -- อ่านการจองด้วย SQL ส่วนต้นสำหรับปิดยอด
      WHERE b.booking_code = ? LIMIT 1`, [bookingCode]);  // ตามรหัสการจอง (booking code)
    if (!rows[0]) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");  // ไม่พบ → 404
    const booking = settlementRecord(rows[0], action);  // คำนวณยอดต่างๆ ตาม action
    validateSettlementState(booking, action);  // ตรวจว่าสถานะการจองทำ action นี้ได้
    const [rooms] = await this.pool.execute(`/* [REQ-07 / BR-14] */  -- อ่านห้องของการจองพร้อมห้องจริงที่จัด
      SELECT br.booking_room_id AS bookingRoomId, br.room_type_id AS roomTypeId,  -- ห้องที่จอง และประเภท
             br.guest_count AS guestCount, r.room_id AS id,  -- จำนวนแขก และรหัสห้องจริง
             r.room_code AS roomCode, r.current_status AS status,  -- เลขห้อง และสถานะ
             rt.type_name AS roomType  -- ชื่อประเภทห้อง
      FROM BookingRoom br  -- จาก BookingRoom
      LEFT JOIN RoomAssignment ra ON ra.assignment_id = (  -- LEFT JOIN การจัดห้องล่าสุด
        SELECT MAX(candidate.assignment_id) FROM RoomAssignment candidate  -- ของห้องที่จองนี้
        WHERE candidate.booking_room_id = br.booking_room_id  -- (เงื่อนไขห้องที่จอง)
          AND candidate.effective_to > candidate.effective_from  -- ที่ยังมีผล
      )  -- (ปิดวงเล็บ)
      LEFT JOIN Room r ON r.room_id = ra.room_id  -- LEFT JOIN ห้องจริง
      LEFT JOIN RoomType rt ON rt.room_type_id = br.room_type_id  -- LEFT JOIN ประเภทห้อง
      WHERE br.booking_id = ? ORDER BY br.booking_room_id  -- ของการจองนี้ เรียงตามห้อง
    `, [booking.id]);  // ค่าที่แทน ?
    return { ...booking, rooms: rooms.map(roomRecord) };  // ส่งข้อมูลการจองพร้อมรายการห้อง
  }  // จบ method previewSettlement

  async settleStay({ bookingId, action, employeeId, method, reference, idempotencyKey, proofReference }) {  // ปิดยอดตอนเช็คอิน/เช็คเอาต์ (รับเงินที่ค้าง)
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction
      const [bookingRows] = await connection.execute(`/* [REQ-07 / BR-13, REQ-05 / BR-35] */${settlementSelect()}  -- อ่านการจองด้วย SQL ส่วนต้นสำหรับปิดยอด
        WHERE b.booking_id = ? FOR UPDATE`, [bookingId]);  // ตามรหัส และล็อก
      if (!bookingRows[0]) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");  // ไม่พบ → 404
      const booking = settlementRecord(bookingRows[0], action);  // คำนวณยอดต่างๆ

      const [replayRows] = idempotencyKey ? await connection.execute(`/* [REQ-05 / BR-16] */  -- ถ้ามี key ให้ตรวจว่าเคยปิดยอดด้วย key นี้หรือยัง
        SELECT payment_id AS id, auto_check_result AS resultData  -- รหัส และผลลัพธ์ที่เก็บไว้
        FROM Payment WHERE idempotency_key = ? FOR UPDATE  -- ตาม key และล็อก
      `, [idempotencyKey]) : [[]];  // ถ้าไม่มี key ให้ถือว่าไม่เคยทำ
      if (replayRows[0]) {  // ถ้าเคยทำแล้ว
        let stored;  // ตัวแปรเก็บผลเดิม
        try { stored = JSON.parse(replayRows[0].resultData); } catch { stored = null; }  // แปลง JSON ถ้าไม่ได้ให้เป็น null
        if (!stored || stored.action !== action  // ถ้าไม่มีผลเดิม หรือ action ไม่ตรง
            || Number(stored.data?.booking?.id) !== bookingId) {  // หรือการจองไม่ตรง
          throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was used for different settlement input");  // ตอบ 409 key ถูกใช้กับข้อมูลอื่น
        }  // จบเงื่อนไข
        await connection.commit();  // ยืนยัน transaction
        return { data: stored.data, replayed: true };  // ส่งผลเดิมกลับ
      }  // จบกรณีซ้ำ

      validateSettlementState(booking, action);  // ตรวจว่าสถานะการจองทำ action นี้ได้
      if (action === "CHECK_IN") {  // ถ้าเป็นการเช็คอิน
        const today = bangkokDate(new Date());  // วันนี้ตามเวลาไทย
        if (today < booking.checkIn || today >= booking.checkOut) {  // ต้องอยู่ในช่วงเข้าพัก
          throw new ApiError(409, "CHECK_IN_DATE_INVALID", "Check-in is outside the booked stay");  // ไม่งั้นตอบ 409
        }  // จบเงื่อนไข
      }  // จบกรณีเช็คอิน
      const assignments = await lockSettlementAssignments(connection, bookingId);  // ล็อกการจัดห้องของทุกห้อง
      if (assignments.length !== booking.roomCount  // จำนวนต้องครบทุกห้อง
          || new Set(assignments.map(({ bookingRoomId }) => bookingRoomId)).size !== booking.roomCount) {  // และห้องที่จองแต่ละห้องมีการจัดเดียว
        throw new ApiError(409, "ROOM_ASSIGNMENT_INCOMPLETE", "Every booked room must have one active assignment");  // ไม่งั้นตอบ 409
      }  // จบเงื่อนไข
      const expectedRoomStatus = action === "CHECK_IN" ? "AVAILABLE" : "OCCUPIED";  // สถานะห้องที่ต้องเป็น: เช็คอิน → ว่าง, เช็คเอาต์ → มีแขกพัก
      if (assignments.some(({ status }) => status !== expectedRoomStatus)) {  // ถ้ามีห้องไหนสถานะไม่ตรง
        throw new ApiError(409, "ROOM_ASSIGNMENT_CONFLICT", "Assigned room status does not match this action");  // ตอบ 409
      }  // จบเงื่อนไข

      const amount = action === "CHECK_IN" ? booking.roomDue : booking.serviceDue;  // ยอดที่ต้องจ่าย: เช็คอิน = ค่าห้องค้าง, เช็คเอาต์ = ค่าบริการค้าง
      const amountCents = decimalToCents(amount);  // แปลงเป็นสตางค์
      let payment = null;  // ข้อมูลการชำระ (ถ้ามี)
      if (amountCents > 0) {  // ถ้ามียอดต้องจ่าย
        if (!method || !idempotencyKey || !proofReference) {  // ต้องมีช่องทาง key และหลักฐาน
          throw new ApiError(400, "PAYMENT_DETAILS_REQUIRED", "Payment details and proof are required when a balance is due");  // ไม่งั้นตอบ 400
        }  // จบเงื่อนไข
        const transactionType = action === "CHECK_IN" ? "BALANCE" : "SERVICE_PAYMENT";  // ประเภท: เช็คอิน = BALANCE, เช็คเอาต์ = SERVICE_PAYMENT
        const [insert] = await connection.execute(`/* [REQ-05 / BR-35, REQ-08 / BR-40] */  -- บันทึกการชำระ
          INSERT INTO Payment  -- ลงตาราง Payment
            (booking_id, transaction_type, direction, method, amount,  -- คอลัมน์ การจอง ประเภท ทิศทาง ช่องทาง ยอด
             status, proof_reference, submitted_at, auto_check_result, idempotency_key)  -- สถานะ หลักฐาน เวลาส่ง ผลตรวจ key
          VALUES (?, ?, 'IN', ?, ?, 'SUBMITTED', ?, CURRENT_TIMESTAMP, '{}', ?)  -- เงินเข้า สถานะ SUBMITTED (รอบัญชีตรวจ)
        `, [bookingId, transactionType, method, amount, proofReference, idempotencyKey]);  // ค่าที่แทน ?
        const reference = `SYS-PAY-${insert.insertId}`;  // เลขอ้างอิงของระบบ
        payment = {  // ข้อมูลการชำระ
          id: Number(insert.insertId), bookingId, transactionType, method,  // รหัส การจอง ประเภท ช่องทาง
          amount, status: "SUBMITTED", proofReference, reference  // ยอด สถานะ หลักฐาน เลขอ้างอิง
        };  // จบ object
      }  // จบกรณีมียอดต้องจ่าย

      const nextStatus = action === "CHECK_IN" ? "CHECKED_IN" : "CHECKED_OUT";  // สถานะการจองใหม่
      const roomStatus = action === "CHECK_IN" ? "OCCUPIED" : "NEEDS_CLEANING";  // สถานะห้องใหม่
      for (const assignment of assignments) {  // วนทุกห้องที่จัด
        if (action === "CHECK_OUT") {  // ถ้าเป็นเช็คเอาต์
          await connection.execute(  // ปิดการจัดห้อง
            "/* [REQ-02 / BR-11] */ UPDATE RoomAssignment SET effective_to = CURRENT_TIMESTAMP WHERE assignment_id = ?",  // SQL ตั้งวันสิ้นสุดเป็นตอนนี้
            [assignment.assignmentId]  // ค่าที่แทน ?
          );  // จบ query
          await connection.execute(`/* [REQ-10 / BR-5] */  -- เพิ่มห้องเข้าคิวทำความสะอาด
            INSERT INTO RoomEvent  -- ลงตาราง RoomEvent
              (room_id, booking_room_id, event_type, status, employee_id, reason)  -- คอลัมน์ที่บันทึก
            VALUES (?, ?, 'CLEANING_QUEUED', 'QUEUED', ?, 'Guest checked out')  -- ประเภท CLEANING_QUEUED
          `, [assignment.id, assignment.bookingRoomId, employeeId]);  // ค่าที่แทน ?
        }  // จบกรณีเช็คเอาต์
        await connection.execute(`/* [REQ-01 / BR-4] */  -- อัปเดตสถานะห้อง
          UPDATE Room SET current_status = ?, status_changed_at = CURRENT_TIMESTAMP,  -- สถานะใหม่ และเวลาเปลี่ยน
            status_changed_by = ?, status_reason = ?, status_version = status_version + 1  -- ผู้เปลี่ยน เหตุผล และเพิ่มเวอร์ชัน
          WHERE room_id = ?  -- ตามรหัสห้อง
        `, [roomStatus, employeeId, action === "CHECK_IN" ? "Guest checked in" : "Guest checked out", assignment.id]);  // ค่าที่แทน ? (เหตุผลตาม action)
      }  // จบวนลูป
      const actionColumn = action === "CHECK_IN"  // คอลัมน์ที่ต้องอัปเดตเพิ่มตาม action
        ? "actual_check_in_at = CURRENT_TIMESTAMP, checked_in_by"  // เช็คอิน: เวลาเช็คอินจริง และผู้เช็คอิน
        : "actual_check_out_at = CURRENT_TIMESTAMP, checked_out_by";  // เช็คเอาต์: เวลาเช็คเอาต์จริง และผู้เช็คเอาต์
      await connection.execute(`/* [REQ-07 / BR-13, BR-14] */  -- อัปเดตการจอง
        UPDATE Booking SET status = ?, status_changed_at = CURRENT_TIMESTAMP,  -- สถานะใหม่ และเวลาเปลี่ยน
          status_changed_by = ?, ${actionColumn} = ? WHERE booking_id = ?  -- ผู้เปลี่ยน และคอลัมน์ตาม action
      `, [nextStatus, employeeId, employeeId, bookingId]);  // ค่าที่แทน ?
      const data = {  // ข้อมูลผลลัพธ์
        payment,  // การชำระ (หรือ null)
        booking: { id: bookingId, code: booking.bookingCode, status: nextStatus },  // ข้อมูลการจอง
        rooms: assignments.map((room) => ({ id: room.id, roomCode: room.roomCode, status: roomStatus }))  // รายการห้องพร้อมสถานะใหม่
      };  // จบ object
      if (payment) {  // ถ้ามีการชำระ
        await connection.execute(  // เก็บผลลัพธ์ไว้ในการชำระ (ใช้กันทำซ้ำ)
          "/* [REQ-05 / BR-16] */ UPDATE Payment SET auto_check_result = ? WHERE payment_id = ?",  // SQL อัปเดต auto_check_result
          [JSON.stringify({ action, reference: payment.reference, data }), payment.id]  // ค่าที่แทน ?
        );  // จบ query
        await writeAudit(connection, {  // บันทึกประวัติการชำระ
          entityType: "Payment", entityId: payment.id, action: "SETTLEMENT_SUBMITTED",  // ประเภท รหัส และการกระทำ
          actor: { type: "employee", id: employeeId }, after: payment  // พนักงาน และข้อมูล
        });  // จบ writeAudit
      }  // จบเงื่อนไข
      await writeAudit(connection, {  // บันทึกประวัติการจอง
        entityType: "Booking", entityId: bookingId, action: nextStatus,  // ประเภท รหัส และการกระทำ (CHECKED_IN/CHECKED_OUT)
        actor: { type: "employee", id: employeeId },  // พนักงาน
        before: { status: booking.status }, after: data  // สถานะก่อน และผลลัพธ์
      });  // จบ writeAudit
      await connection.commit();  // ยืนยัน transaction
      return { data, replayed: false };  // ส่งผลกลับ
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      if (error?.code === "ER_DUP_ENTRY") {  // ถ้า key ซ้ำ
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was already used");  // ตอบ 409
      }  // จบเงื่อนไข
      throw error;  // error อื่นส่งต่อ
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection
    }
  }  // จบ method settleStay

  async financialSummary({ from, to }) {  // สรุปการเงินตามช่วงวันที่
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    let previousTimeZone;  // เก็บ time zone เดิมไว้คืนค่าภายหลัง
    try {  // เริ่มส่วนที่อาจเกิด error
      const [[session]] = await connection.query("SELECT @@session.time_zone AS timeZone");  // อ่าน time zone ปัจจุบันของ session
      previousTimeZone = session.timeZone;  // เก็บไว้
      await connection.query("SET time_zone = '+00:00'");  // ตั้ง time zone เป็น UTC ชั่วคราว (ให้แปลงเวลาไทยถูกต้อง)
      await connection.beginTransaction();  // เริ่ม transaction
      const periodWhere = `p.direction = 'IN'  -- เงื่อนไขที่ใช้ซ้ำ: เงินเข้า
        AND p.status IN ('VERIFIED', 'APPROVED', 'COMPLETED')  -- ที่ตรวจ/อนุมัติ/สำเร็จแล้ว
        AND DATE(CONVERT_TZ(p.submitted_at, '+00:00', '+07:00')) BETWEEN ? AND ?`;  // และวันที่ส่ง (แปลงเป็นเวลาไทย) อยู่ในช่วงที่ขอ
      const [[totalRow]] = await connection.execute(`/* [REQ-05 / BR-15] */  -- ยอดรวมและจำนวนรายการ
        SELECT CAST(COALESCE(SUM(p.amount), 0) AS CHAR) AS incomingTotal,  -- รวมยอดเงินเข้า
               COUNT(*) AS paymentCount  -- นับจำนวนรายการ
        FROM Payment p WHERE ${periodWhere}  -- ตามเงื่อนไขช่วงเวลา
      `, [from, to]);  // ส่ง from และ to
      const [methods] = await connection.execute(`/* [REQ-05 / BR-15] */  -- แยกตามช่องทางชำระ
        SELECT p.method, CAST(SUM(p.amount) AS CHAR) AS amount, COUNT(*) AS count  -- ช่องทาง ยอด และจำนวน
        FROM Payment p WHERE ${periodWhere}  -- ตามเงื่อนไขช่วงเวลา
        GROUP BY p.method ORDER BY p.method  -- จัดกลุ่มและเรียงตามช่องทาง
      `, [from, to]);  // ส่ง from และ to
      const [types] = await connection.execute(`/* [REQ-05 / BR-15] */  -- แยกตามประเภทการชำระ
        SELECT p.transaction_type AS transactionType,  -- ประเภท
               CAST(SUM(p.amount) AS CHAR) AS amount, COUNT(*) AS count  -- ยอด และจำนวน
        FROM Payment p WHERE ${periodWhere}  -- ตามเงื่อนไขช่วงเวลา
        GROUP BY p.transaction_type ORDER BY p.transaction_type  -- จัดกลุ่มและเรียงตามประเภท
      `, [from, to]);  // ส่ง from และ to
      await connection.commit();  // ยืนยัน transaction
      return {  // ส่งผลกลับ
        data: {  // ข้อมูลสรุป
          from,  // วันเริ่ม
          to,  // วันสิ้นสุด
          incomingTotal: totalRow.incomingTotal,  // ยอดเงินเข้ารวม
          paymentCount: Number(totalRow.paymentCount),  // จำนวนรายการ
          byMethod: methods.map((row) => ({ ...row, count: Number(row.count) })),  // แยกตามช่องทาง
          byTransactionType: types.map((row) => ({ ...row, count: Number(row.count) }))  // แยกตามประเภท
        }  // จบ data
      };  // จบ object
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      throw error;  // ส่ง error ต่อ
    } finally {  // ทำเสมอ
      let reusable = true;  // connection ยังใช้ต่อได้หรือไม่
      if (previousTimeZone) {  // ถ้ามี time zone เดิม
        await connection.query("SET time_zone = ?", [previousTimeZone]).catch(() => {  // คืนค่า time zone เดิม ถ้าคืนไม่สำเร็จ
          reusable = false;  // ทำเครื่องหมายว่าใช้ต่อไม่ได้
          connection.destroy();  // ทำลาย connection ทิ้ง
        });  // จบ catch
      }  // จบเงื่อนไข
      if (reusable) connection.release();  // ถ้าใช้ต่อได้คืนให้ pool
    }
  }  // จบ method financialSummary
}  // จบคลาส PaymentsRepository

async function acceptedIncomingCents(connection, bookingId) {  // รวมยอดเงินเข้าที่ยอมรับแล้วของการจอง (สตางค์)
  const [[row]] = await connection.execute(`/* [REQ-05 / BR-16, BR-35] */  -- ยิง query
    SELECT CAST(COALESCE(SUM(amount), 0) AS CHAR) AS paid  -- รวมยอด
    FROM Payment  -- จากตาราง Payment
    WHERE booking_id = ? AND direction = 'IN'  -- ของการจองนี้ เงินเข้า
      AND status IN ('VERIFIED', 'APPROVED', 'COMPLETED')  -- ที่ตรวจ/อนุมัติ/สำเร็จแล้ว
  `, [bookingId]);  // ค่าที่แทน ?
  return decimalToCents(row.paid);  // แปลงเป็นสตางค์แล้วส่งกลับ
}  // จบ acceptedIncomingCents

function settlementSelect() {  // SQL ส่วนต้นสำหรับปิดยอด
  return `SELECT b.booking_id AS id, b.booking_code AS bookingCode, b.status,  -- รหัส รหัสจอง สถานะ
                 DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,  -- วันเช็คอิน
                 DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,  -- วันเช็คเอาต์
                 CAST(b.room_subtotal_snapshot AS CHAR) AS roomSubtotal,  -- ยอดค่าห้อง
                 CAST(b.discount_total_snapshot AS CHAR) AS discountTotal,  -- ยอดส่วนลด
                 CAST(b.service_subtotal_snapshot AS CHAR) AS serviceSubtotal,  -- ยอดบริการ
                 c.full_name AS customerName, c.phone AS customerPhone,  -- ชื่อและเบอร์ลูกค้า
                 (SELECT COUNT(*) FROM BookingRoom br WHERE br.booking_id = b.booking_id) AS roomCount,  -- จำนวนห้อง
                 CAST(COALESCE((SELECT SUM(p.amount) FROM Payment p  -- ยอดที่จ่ายค่าห้องแล้ว
                   WHERE p.booking_id = b.booking_id AND p.direction = 'IN'  -- ของการจองนี้ เงินเข้า
                     AND p.status IN ('VERIFIED', 'APPROVED', 'COMPLETED')  -- ที่ยอมรับแล้ว
                     AND p.transaction_type <> 'SERVICE_PAYMENT'), 0) AS CHAR) AS roomPaid,  -- ไม่ใช่ค่าบริการ
                 CAST(COALESCE((SELECT SUM(p.amount) FROM Payment p  -- ยอดที่จ่ายค่าบริการแล้ว
                   WHERE p.booking_id = b.booking_id AND p.direction = 'IN'  -- ของการจองนี้ เงินเข้า
                     AND p.status IN ('VERIFIED', 'APPROVED', 'COMPLETED')  -- ที่ยอมรับแล้ว
                     AND p.transaction_type = 'SERVICE_PAYMENT'), 0) AS CHAR) AS servicePaid  -- เฉพาะค่าบริการ
          FROM Booking b JOIN Customer c ON c.customer_id = b.customer_id`;  // จาก Booking เชื่อม Customer
}  // จบ settlementSelect

function settlementRecord(row, action) {  // คำนวณยอดค้างจากข้อมูลการจอง
  const roomNetCents = Math.max(0,  // ค่าห้องสุทธิ = ค่าห้อง
    decimalToCents(row.roomSubtotal ?? "0") - decimalToCents(row.discountTotal ?? "0"));  // − ส่วนลด (ไม่ต่ำกว่า 0)
  const roomDueCents = Math.max(0, roomNetCents - decimalToCents(row.roomPaid));  // ค่าห้องค้าง = สุทธิ − ที่จ่ายแล้ว
  const serviceDueCents = Math.max(0,  // ค่าบริการค้าง =
    decimalToCents(row.serviceSubtotal ?? "0") - decimalToCents(row.servicePaid));  // ยอดบริการ − ที่จ่ายแล้ว
  return {  // ส่งผลกลับ
    id: Number(row.id), bookingCode: row.bookingCode, status: row.status,  // รหัส รหัสจอง สถานะ
    checkIn: row.checkIn, checkOut: row.checkOut, roomCount: Number(row.roomCount),  // วันเข้า วันออก จำนวนห้อง
    customer: { name: row.customerName, phone: row.customerPhone },  // ข้อมูลลูกค้า
    roomDue: centsToDecimal(roomDueCents), serviceDue: centsToDecimal(serviceDueCents),  // ค่าห้องค้าง และค่าบริการค้าง
    amountDue: centsToDecimal(action === "CHECK_IN" ? roomDueCents : serviceDueCents)  // ยอดที่ต้องจ่ายตาม action
  };  // จบ object
}  // จบ settlementRecord

function validateSettlementState(booking, action) {  // ตรวจสถานะการจองตาม action
  const allowed = action === "CHECK_IN"  // สถานะที่อนุญาต
    ? ["CONFIRMED", "LATE_ARRIVAL"]  // เช็คอิน: ยืนยันแล้วหรือแจ้งมาสาย
    : ["CHECKED_IN"];  // เช็คเอาต์: ต้องเช็คอินแล้ว
  if (!allowed.includes(booking.status)) {  // ถ้าสถานะไม่อยู่ในที่อนุญาต
    const message = action === "CHECK_IN"  // ข้อความ error ตามกรณี
      ? booking.status === "CHECKED_IN"  // เช็คอินแล้ว
        ? "This booking has already been checked in"  // เช็คอินไปแล้ว
        : `Booking cannot be checked in while its status is ${booking.status}`  // สถานะอื่น
      : booking.status === "CHECKED_OUT"  // เช็คเอาต์แล้ว
        ? "This booking has already been checked out"  // เช็คเอาต์ไปแล้ว
        : `Booking cannot be checked out while its status is ${booking.status}`;  // สถานะอื่น
    throw new ApiError(409, "BOOKING_TRANSITION_INVALID",  // ตอบ 409
      message);  // พร้อมข้อความ
  }  // จบเงื่อนไข
}  // จบ validateSettlementState

async function lockSettlementAssignments(connection, bookingId) {  // ล็อกการจัดห้องล่าสุดของทุกห้องในการจอง
  const [rows] = await connection.execute(`/* [REQ-07 / BR-14] */  -- ยิง query
    SELECT ra.assignment_id AS assignmentId, ra.booking_room_id AS bookingRoomId,  -- รหัสการจัด และห้องที่จอง
           r.room_id AS id, r.room_code AS roomCode, r.current_status AS status  -- ห้องจริง เลขห้อง และสถานะ
    FROM BookingRoom br  -- จาก BookingRoom
    JOIN RoomAssignment ra ON ra.assignment_id = (  -- เชื่อมการจัดห้องล่าสุด
      SELECT MAX(candidate.assignment_id) FROM RoomAssignment candidate  -- ของห้องที่จองนี้
      WHERE candidate.booking_room_id = br.booking_room_id  -- (เงื่อนไขห้องที่จอง)
        AND candidate.effective_to > candidate.effective_from  -- ที่ยังมีผล
    )  -- (ปิดวงเล็บ)
    JOIN Room r ON r.room_id = ra.room_id  -- เชื่อม Room
    WHERE br.booking_id = ? ORDER BY br.booking_room_id FOR UPDATE  -- ของการจองนี้ เรียงและล็อก
  `, [bookingId]);  // ค่าที่แทน ?
  return rows.map((row) => ({  // แปลงแต่ละแถว
    assignmentId: Number(row.assignmentId), bookingRoomId: Number(row.bookingRoomId),  // รหัสการจัด และห้องที่จอง
    id: Number(row.id), roomCode: row.roomCode, status: row.status  // ห้องจริง เลขห้อง สถานะ
  }));  // จบการแปลง
}  // จบ lockSettlementAssignments

function roomRecord(row) {  // แปลงแถวห้องที่จอง
  return {  // ส่ง object กลับ
    id: row.id == null ? null : Number(row.id),  // รหัสห้องจริง (ยังไม่จัดเป็น null)
    bookingRoomId: Number(row.bookingRoomId),  // ห้องที่จอง
    roomTypeId: Number(row.roomTypeId),  // ประเภทห้อง
    roomType: row.roomType,  // ชื่อประเภท
    guestCount: Number(row.guestCount),  // จำนวนแขก
    roomCode: row.roomCode,  // เลขห้อง
    status: row.status  // สถานะห้อง
  };  // จบ object
}  // จบ roomRecord

function bangkokDate(value) {  // แปลงเวลาเป็นวันที่ตามเวลาไทย
  return new Intl.DateTimeFormat("en-CA", {  // สร้างตัวจัดรูปแบบ
    timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit"  // เวลาไทย ปี/เดือน/วัน
  }).format(value);  // จัดรูปแบบ
}  // จบ bangkokDate

function receiptRecord(row, totalCents, paidCents) {  // แปลงแถวการรับเงิน
  return {  // ส่ง object กลับ
    id: Number(row.id),  // รหัส
    bookingId: Number(row.bookingId),  // การจอง
    transactionType: row.transactionType,  // ประเภท
    method: row.method,  // ช่องทาง
    amount: row.amount,  // ยอด
    status: row.status,  // สถานะ
    submittedAt: row.submittedAt,  // เวลาส่ง
    verifiedAt: row.verifiedAt,  // เวลาตรวจ
    outstanding: centsToDecimal(Math.max(0, totalCents - paidCents))  // ยอดค้าง
  };  // จบ object
}  // จบ receiptRecord

function decisionResponse(paymentId, bookingId, payment, booking) {  // สร้างผลลัพธ์การตัดสิน
  return {  // ส่ง object กลับ
    payment: {  // ข้อมูลการชำระ
      id: paymentId,  // รหัส
      status: payment.status,  // สถานะ
      verifiedBy: payment.verifiedBy == null ? null : Number(payment.verifiedBy),  // ผู้ตรวจ
      verifiedAt: payment.verifiedAt,  // เวลาตรวจ
      rejectionReason: payment.rejectionReason  // เหตุผลที่ปฏิเสธ
    },  // จบ payment
    booking: {  // ข้อมูลการจอง
      id: bookingId,  // รหัส
      status: booking.status,  // สถานะ
      holdExpiresAt: booking.holdExpiresAt  // เวลาหมดการถือห้อง
    }  // จบ booking
  };  // จบ object
}  // จบ decisionResponse

function accountingSelect() {  // SQL ส่วนต้นสำหรับหน้าบัญชี
  return `SELECT p.payment_id AS id, p.related_payment_id AS relatedPaymentId,  -- รหัส และรายการอ้างอิง
                 p.transaction_type AS transactionType, p.direction, p.method,  -- ประเภท ทิศทาง ช่องทาง
                 CAST(p.amount AS CHAR) AS amount, p.status,  -- ยอด และสถานะ
                 p.submitted_at AS submittedAt, p.verified_at AS verifiedAt,  -- เวลาส่ง และเวลาตรวจ
                 p.rejection_reason AS rejectionReason,  -- เหตุผลที่ปฏิเสธ
                 b.booking_id AS bookingId, b.booking_code AS bookingCode,  -- รหัสการจอง และรหัสจอง
                 b.status AS bookingStatus, b.channel AS bookingChannel,  -- สถานะ และช่องทางการจอง
                 DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,  -- วันเช็คอิน
                 DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,  -- วันเช็คเอาต์
                 c.customer_id AS customerId, c.full_name AS customerName,  -- รหัสและชื่อลูกค้า
                 c.email AS customerEmail, c.phone AS customerPhone  -- อีเมล และเบอร์
          FROM Payment p  -- จากตาราง Payment
          JOIN Booking b ON b.booking_id = p.booking_id  -- เชื่อม Booking
          JOIN Customer c ON c.customer_id = b.customer_id`;  // เชื่อม Customer
}  // จบ accountingSelect

function accountingRecord(row) {  // แปลงแถวสำหรับหน้าบัญชี
  return {  // ส่ง object กลับ
    id: Number(row.id),  // รหัส
    relatedPaymentId: row.relatedPaymentId == null ? null : Number(row.relatedPaymentId),  // รายการอ้างอิง
    transactionType: row.transactionType,  // ประเภท
    direction: row.direction,  // ทิศทาง
    method: row.method,  // ช่องทาง
    amount: row.amount,  // ยอด
    status: row.status,  // สถานะ
    submittedAt: row.submittedAt,  // เวลาส่ง
    verifiedAt: row.verifiedAt,  // เวลาตรวจ
    rejectionReason: row.rejectionReason,  // เหตุผลที่ปฏิเสธ
    proofUrl: `/api/payments/${Number(row.id)}/proof`,  // ลิงก์ดูหลักฐาน
    booking: {  // ข้อมูลการจอง
      id: Number(row.bookingId),  // รหัส
      code: row.bookingCode,  // รหัสจอง
      status: row.bookingStatus,  // สถานะ
      channel: row.bookingChannel,  // ช่องทาง
      checkIn: row.checkIn,  // วันเช็คอิน
      checkOut: row.checkOut  // วันเช็คเอาต์
    },  // จบ booking
    customer: {  // ข้อมูลลูกค้า
      id: Number(row.customerId),  // รหัส
      name: row.customerName,  // ชื่อ
      email: row.customerEmail,  // อีเมล
      phone: row.customerPhone  // เบอร์
    }  // จบ customer
  };  // จบ object
}  // จบ accountingRecord

async function bookingTypeIds(connection, bookingId, customerId) {  // หาประเภทห้องทั้งหมดในการจองของลูกค้า
  const [rows] = await connection.execute(`/* [REQ-02 / BR-27] */  -- ยิง query
    SELECT DISTINCT br.room_type_id AS roomTypeId  -- รหัสประเภทแบบไม่ซ้ำ
    FROM Booking b JOIN BookingRoom br ON br.booking_id = b.booking_id  -- จาก Booking เชื่อม BookingRoom
    WHERE b.booking_id = ? AND b.customer_id = ?  -- ของการจองนี้และลูกค้านี้
    ORDER BY br.room_type_id  -- เรียงตามรหัส
  `, [bookingId, customerId]);  // ค่าที่แทน ?
  return rows.map(({ roomTypeId }) => Number(roomTypeId));  // แปลงเป็น number
}  // จบ bookingTypeIds

async function lockInventory(connection, typeIds) {  // ล็อกประเภทห้องและห้อง ตามลำดับเดียวกับการจอง (กัน deadlock)
  const placeholders = typeIds.map(() => "?").join(", ");  // สร้าง ?, ?, ... ตามจำนวน
  await connection.execute(`/* [REQ-02 / BR-27] */  -- ล็อกประเภทห้อง
    SELECT room_type_id FROM RoomType  -- จากตาราง RoomType
    WHERE room_type_id IN (${placeholders}) ORDER BY room_type_id FOR UPDATE  -- ตามรายการ เรียงและล็อก
  `, typeIds);  // ส่งรายการ
  await connection.execute(`/* [REQ-02 / BR-27] */  -- ล็อกห้อง
    SELECT room_id FROM Room  -- จากตาราง Room
    WHERE room_type_id IN (${placeholders}) ORDER BY room_id FOR UPDATE  -- ของประเภทเหล่านั้น เรียงและล็อก
  `, typeIds);  // ส่งรายการ
}  // จบ lockInventory

async function lockOwnedBooking(connection, bookingId, customerId) {  // ล็อกการจองของลูกค้า
  const [rows] = await connection.execute(`/* [REQ-04 / BR-34, REQ-05 / BR-37] */  -- ยิง query
    SELECT booking_id AS id, status,  -- รหัส และสถานะ
           CAST(room_subtotal_snapshot AS CHAR) AS roomSubtotal,  -- ยอดค่าห้อง
           CAST(discount_total_snapshot AS CHAR) AS discountTotal,  -- ยอดส่วนลด
           CAST(deposit_rate AS CHAR) AS depositRate,  -- อัตรามัดจำ
           (hold_expires_at > CURRENT_TIMESTAMP) AS holdActive  -- ยังอยู่ในเวลาถือห้องหรือไม่
    FROM Booking  -- จากตาราง Booking
    WHERE booking_id = ? AND customer_id = ?  -- ของการจองนี้และลูกค้านี้
    FOR UPDATE  -- ล็อกแถว
  `, [bookingId, customerId]);  // ค่าที่แทน ?
  if (!rows[0]) return null;  // ไม่พบส่ง null
  return { ...rows[0], id: Number(rows[0].id), holdActive: Boolean(rows[0].holdActive) };  // แปลงรหัสและ holdActive
}  // จบ lockOwnedBooking

function expectedInitialPayment(booking) {  // คำนวณยอดที่ต้องจ่ายครั้งแรก
  const totalCents = Math.max(0,  // ยอดรวม =
    decimalToCents(booking.roomSubtotal ?? "0") - decimalToCents(booking.discountTotal ?? "0"));  // ค่าห้อง − ส่วนลด (ไม่ต่ำกว่า 0)
  if (totalCents === 0) {  // ถ้าไม่ต้องจ่าย
    throw new ApiError(409, "BOOKING_PAYMENT_NOT_REQUIRED", "Booking does not require payment");  // ตอบ 409
  }  // จบเงื่อนไข
  const dueCents = Math.max(1, percentageOfCents(totalCents, booking.depositRate));  // ยอดที่ต้องจ่าย = ยอดรวม × อัตรามัดจำ (อย่างน้อย 1 สตางค์)
  return {  // ส่งผลกลับ
    amount: centsToDecimal(dueCents),  // ยอดเงิน
    transactionType: booking.depositRate === "100.00" ? "FULL_PAYMENT" : "DEPOSIT"  // มัดจำ 100% = จ่ายเต็ม ไม่งั้นเป็นมัดจำ
  };  // จบ object
}  // จบ expectedInitialPayment

function paymentRecord(row) {  // แปลงแถวการชำระ
  return {  // ส่ง object กลับ
    id: Number(row.id),  // รหัส
    relatedPaymentId: row.relatedPaymentId == null ? null : Number(row.relatedPaymentId),  // รายการอ้างอิง
    bookingId: Number(row.bookingId),  // การจอง
    transactionType: row.transactionType,  // ประเภท
    amount: row.amount,  // ยอด
    status: row.status,  // สถานะ
    proofReference: row.proofReference,  // หลักฐาน
    submittedAt: row.submittedAt  // เวลาส่ง
  };  // จบ object
}  // จบ paymentRecord

function validateReplay(replay, expected) {  // ตรวจว่าการส่งซ้ำตรงกับข้อมูลเดิม
  if (replay.bookingId !== expected.bookingId  // การจองไม่ตรง
      || replay.relatedPaymentId !== expected.relatedPaymentId  // หรือรายการอ้างอิงไม่ตรง
      || replay.transactionType !== expected.transactionType  // หรือประเภทไม่ตรง
      || replay.amount !== expected.amount) {  // หรือยอดไม่ตรง
    throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was used for different payment input");  // ตอบ 409
  }  // จบเงื่อนไข
}  // จบ validateReplay

function notFound() {  // สร้าง error ไม่พบการจอง
  return new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");  // 404 BOOKING_NOT_FOUND
}  // จบ notFound
