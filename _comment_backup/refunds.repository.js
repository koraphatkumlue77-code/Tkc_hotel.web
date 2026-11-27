/**
 * โครงสร้างไฟล์: api/modules/refunds/repository.js
 * หน้าที่: ติดต่อฐานข้อมูลของโมดูล การคืนเงิน
 * ลำดับการทำงาน: รับคำสั่งจาก service → ทำ SQL/transaction → คืนข้อมูลจากฐานข้อมูล
 */

// ╔════════════════════════════════════════════════════════════════════╗
// ║            คำอธิบายโมดูล Refunds Repository (ภาษาไทย)               ║
// ╚════════════════════════════════════════════════════════════════════╝
//
// ── ภาพรวม ──────────────────────────────────────────────────────────
// โมดูลนี้จัดการ "การคืนเงิน" (Refund) — ร้องขอ, อนุมัติ/ปฏิเสธ, จ่ายคืน
// ⚠️ สำคัญ: ไม่มีตาราง Refund แยก! ใช้ตาราง Payment เดียวกัน แต่แยกด้วย:
//   - transaction_type = 'REFUND_REQUEST' (คำขอคืนเงิน)
//   - transaction_type = 'REFUND_PAYOUT'  (จ่ายเงินคืนจริง)
//   - direction = 'OUT' (เงินออก)
//
// ── ตารางที่เกี่ยวข้อง ──────────────────────────────────────────────
// Payment — ใช้เป็นทั้ง payment และ refund
//   - payment_id        : PK
//   - booking_id        : FK → Booking
//   - transaction_type  : 'REFUND_REQUEST' หรือ 'REFUND_PAYOUT'
//   - direction         : 'OUT' (เงินออก)
//   - status            : PENDING → APPROVED/REJECTED → COMPLETED
//   - amount_cents      : จำนวนเงิน (สตางค์)
//   - related_payment_id: ชี้กลับไปที่ payment ต้นทาง / คำขอ refund
//   - idempotency_key   : ป้องกัน duplicate payout
//
// ── Method: request(paymentId, { amountCents, reason }, principal) ──
// ลูกค้า/พนักงานร้องขอคืนเงิน
// ขั้นตอน (ใน transaction):
//   1. Lock payment ต้นทาง (FOR UPDATE)
//   2. ตรวจว่า payment ต้นทางเป็น IN + VERIFIED (จ่ายแล้วจริง)
//   3. คำนวณยอดที่คืนได้:
//      availableCents = source.amount − SUM(PENDING/APPROVED refund requests)
//   4. ตรวจว่า amountCents ≤ availableCents (ไม่คืนเกินที่จ่ายมา)
//   5. INSERT Payment (REFUND_REQUEST, PENDING, OUT)
//   6. เขียน AuditLog
// Pattern: Lock → Validate Source → Calculate Available → Insert → Audit
// BR: จำนวนคืนต้องไม่เกินยอดที่จ่ายมา − ยอดที่ขอคืนไปแล้ว
//
// ── Method: list(page, limit, status, bookingId) ───────────────────
// ดึงรายการ refund requests ทั้งหมด พร้อม pagination
// JOIN: Payment(refund) → Payment(source) → Booking → Customer
// กรองได้ตาม status และ bookingId
//
// ── Method: decide(refundId, { action, reason }, principal) ────────
// พนักงานอนุมัติหรือปฏิเสธคำขอคืนเงิน
// ขั้นตอน (ใน transaction):
//   1. Lock refund request (FOR UPDATE)
//   2. ตรวจว่าสถานะเป็น PENDING
//   3. UPDATE status → APPROVED หรือ REJECTED + reason
//   4. เขียน AuditLog
// Pattern: Lock → Validate Status → Update → Audit
//
// ── Method: payout(refundId, { method, reference }, principal) ─────
// จ่ายเงินคืนจริง (หลังอนุมัติแล้ว)
// ขั้นตอน (ใน transaction):
//   1. Lock refund request (FOR UPDATE)
//   2. ตรวจสถานะ = APPROVED
//   3. ตรวจ idempotency_key ว่ายังไม่เคย payout (ป้องกันจ่ายซ้ำ)
//   4. INSERT Payment ใหม่ (REFUND_PAYOUT, COMPLETED, OUT)
//   5. UPDATE คำขอเดิม status → COMPLETED
//   6. เขียน AuditLog
// Pattern: Lock → Validate → Idempotency Check → Insert Payout → 
//          Update Request → Audit
// BR: จ่ายคืนได้ครั้งเดียว (idempotency)
//
// ── Error Handling ──────────────────────────────────────────────────
// ER_DUP_ENTRY        : idempotency_key ซ้ำ → 409 Conflict
// ER_LOCK_DEADLOCK     : deadlock → retry (MySQL auto-retry)
// ER_LOCK_WAIT_TIMEOUT : lock timeout → 503 Service Unavailable
//
// ── Pattern ที่ใช้ ──────────────────────────────────────────────────
// - Refund = Payment row: ใช้ตาราง Payment ไม่สร้างตารางใหม่
// - Available amount calc: ยอดต้นทาง − ยอด refund ที่ค้างอยู่
// - Idempotency key: ป้องกันจ่ายเงินคืนซ้ำ
// - FOR UPDATE locking: ล็อค row ป้องกัน race condition
// - Deadlock/Timeout handling: จับ MySQL lock errors
//
// ── FR/BR ที่เกี่ยวข้อง ─────────────────────────────────────────────
// FR: ร้องขอคืนเงิน / อนุมัติ-ปฏิเสธ / จ่ายเงินคืน
// BR: คืนเงินไม่เกินยอดที่จ่ายมา − ยอดที่ขอคืนแล้ว
// BR: ต้องอนุมัติก่อนจ่ายได้ (PENDING → APPROVED → payout)
// BR: จ่ายคืนได้ครั้งเดียว (idempotency)
// Entity: Payment (as Refund), Booking, Customer
// Table: Payment, Booking, Customer, AuditLog
//

// SQL คืนเงินใช้ Payment ประเภท REFUND_REQUEST/REFUND_PAYOUT ไม่ได้แยกตาราง Refund
import { ApiError } from "../../middleware/errors.js";
import { writeAudit } from "../auth/repository.js";
import { centsToDecimal, decimalToCents } from "../bookings/money.js";

export class RefundsRepository {
  constructor(pool) { this.pool = pool; }

  async request(paymentId, input, employeeId) {
    return this.#transaction(async (connection) => {
      const [rows] = await connection.execute(`SELECT payment_id AS id, booking_id AS bookingId,
        transaction_type AS transactionType, direction, status, CAST(amount AS CHAR) AS amount
        FROM Payment WHERE payment_id = ? FOR UPDATE`, [paymentId]);
      const source = rows[0];
      if (!source || source.direction !== "IN" || !["VERIFIED","APPROVED","COMPLETED"].includes(source.status)) throw new ApiError(404, "REFUND_SOURCE_NOT_FOUND", "Refundable payment was not found");
      const [[reserved]] = await connection.execute(`SELECT COALESCE(SUM(amount), 0) AS amount FROM Payment
        WHERE related_payment_id = ? AND transaction_type = 'REFUND_REQUEST' AND status IN ('PENDING','APPROVED','COMPLETED') FOR UPDATE`, [paymentId]);
      const available = decimalToCents(source.amount) - decimalToCents(String(reserved.amount));
      const amountCents = decimalToCents(input.amount);
      if (amountCents > available) throw new ApiError(409, "REFUND_EXCEEDS_AVAILABLE", "Refund exceeds available payment amount", { available: centsToDecimal(Math.max(0, available)) });
      const [result] = await connection.execute(`INSERT INTO Payment
        (related_payment_id, booking_id, transaction_type, direction, amount, status,
         submitted_at, requested_by, requested_at, request_reason)
        VALUES (?, ?, 'REFUND_REQUEST', 'NONE', ?, 'PENDING', CURRENT_TIMESTAMP, ?, CURRENT_TIMESTAMP, ?)`,
      [paymentId, source.bookingId, input.amount, employeeId, input.reason]);
      const response = { id: Number(result.insertId), sourcePaymentId: paymentId, bookingId: Number(source.bookingId), amount: input.amount, status: "PENDING", reason: input.reason };
      await writeAudit(connection, { entityType: "Payment", entityId: response.id, action: "REFUND_REQUESTED", actor: { type: "employee", id: employeeId }, after: response, reason: input.reason });
      return response;
    });
  }

  async list({ page, limit }) {
    const [[count]] = await this.pool.execute("SELECT COUNT(*) AS total FROM Payment WHERE transaction_type = 'REFUND_REQUEST'");
    const [rows] = await this.pool.execute(`${REFUND_SELECT} ORDER BY p.created_at DESC, p.payment_id DESC LIMIT ? OFFSET ?`, [limit, (page - 1) * limit]);
    return { data: rows.map(refundRecord), meta: { page, limit, total: Number(count.total) } };
  }

  async decide(refundId, decision, input, employeeId) {
    return this.#transaction(async (connection) => {
      const request = await lockRefund(connection, refundId);
      if (request.status !== "PENDING") throw new ApiError(409, "REFUND_ALREADY_DECIDED", "Refund was already decided");
      if (decision === "APPROVED") await connection.execute("UPDATE Payment SET status = 'APPROVED', approved_by = ?, approved_at = CURRENT_TIMESTAMP WHERE payment_id = ?", [employeeId, refundId]);
      else await connection.execute("UPDATE Payment SET status = 'REJECTED', approved_by = ?, approved_at = CURRENT_TIMESTAMP, rejection_reason = ? WHERE payment_id = ?", [employeeId, input.reason, refundId]);
      const response = { ...request, status: decision, decisionReason: input.reason };
      await writeAudit(connection, { entityType: "Payment", entityId: refundId, action: `REFUND_${decision}`, actor: { type: "employee", id: employeeId }, before: request, after: response, reason: input.reason });
      return response;
    });
  }

  async payout(refundId, input, employeeId) {
    return this.#transaction(async (connection) => {
      const [replays] = await connection.execute("SELECT payment_id AS id, related_payment_id AS refundId, booking_id AS bookingId, method, CAST(amount AS CHAR) AS amount, status FROM Payment WHERE idempotency_key = ? FOR UPDATE", [input.idempotencyKey]);
      if (replays[0]) {
        const replay = replays[0];
        if (Number(replay.refundId) !== refundId || replay.method !== input.method || replay.status !== "COMPLETED") throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was used for different input");
        return { data: payoutRecord(replay), replayed: true };
      }
      const request = await lockRefund(connection, refundId);
      if (request.status !== "APPROVED") throw new ApiError(409, "REFUND_NOT_APPROVED", "Refund must be approved before payout");
      const [existing] = await connection.execute("SELECT payment_id AS id FROM Payment WHERE transaction_type = 'REFUND_PAYOUT' AND related_payment_id = ? FOR UPDATE", [refundId]);
      if (existing[0]) throw new ApiError(409, "REFUND_ALREADY_PAID", "Refund payout was already recorded");
      const [result] = await connection.execute(`INSERT INTO Payment
        (related_payment_id, booking_id, transaction_type, direction, method, amount, status,
         submitted_at, verified_at, processed_by, processed_at, idempotency_key)
        VALUES (?, ?, 'REFUND_PAYOUT', 'OUT', ?, ?, 'COMPLETED', CURRENT_TIMESTAMP,
                CURRENT_TIMESTAMP, ?, CURRENT_TIMESTAMP, ?)`,
      [refundId, request.bookingId, input.method, request.amount, employeeId, input.idempotencyKey]);
      await connection.execute("UPDATE Payment SET status = 'COMPLETED', processed_by = ?, processed_at = CURRENT_TIMESTAMP WHERE payment_id = ?", [employeeId, refundId]);
      const data = { id: Number(result.insertId), refundId, bookingId: request.bookingId, method: input.method, amount: request.amount, status: "COMPLETED" };
      await writeAudit(connection, { entityType: "Payment", entityId: data.id, action: "REFUND_PAID", actor: { type: "employee", id: employeeId }, after: data });
      return { data, replayed: false };
    });
  }

  async #transaction(work) {
    const connection = await this.pool.getConnection();
    try { await connection.beginTransaction(); const result = await work(connection); await connection.commit(); return result; }
    catch (error) {
      await connection.rollback();
      if (["ER_DUP_ENTRY", "ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT"].includes(error?.code)) {
        throw new ApiError(409, "REFUND_CONFLICT", "Refund operation conflicts with an existing record");
      }
      throw error;
    }
    finally { connection.release(); }
  }
}

const REFUND_SELECT = `SELECT p.payment_id AS id, p.related_payment_id AS sourcePaymentId,
  p.booking_id AS bookingId, CAST(p.amount AS CHAR) AS amount, p.status,
  p.request_reason AS reason, p.requested_at AS requestedAt, p.approved_at AS approvedAt,
  p.rejection_reason AS rejectionReason FROM Payment p WHERE p.transaction_type = 'REFUND_REQUEST'`;
async function lockRefund(connection, id) { const [rows] = await connection.execute(`${REFUND_SELECT} AND p.payment_id = ? FOR UPDATE`, [id]); if (!rows[0]) throw new ApiError(404, "REFUND_NOT_FOUND", "Refund request was not found"); return refundRecord(rows[0]); }
function refundRecord(row) { return { ...row, id: Number(row.id), sourcePaymentId: Number(row.sourcePaymentId), bookingId: Number(row.bookingId) }; }
function payoutRecord(row) { return { id: Number(row.id), refundId: Number(row.refundId), bookingId: Number(row.bookingId), method: row.method, amount: row.amount, status: row.status }; }
