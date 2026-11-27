/**
 * โครงสร้างไฟล์: api/modules/payments/repository.js
 * หน้าที่: ติดต่อฐานข้อมูลของโมดูล การชำระเงิน
 * ลำดับการทำงาน: รับคำสั่งจาก service → ทำ SQL/transaction → คืนข้อมูลจากฐานข้อมูล
 */

// ╔════════════════════════════════════════════════════════════════════╗
// ║           คำอธิบายโมดูล Payments Repository (ภาษาไทย)               ║
// ╚════════════════════════════════════════════════════════════════════╝
//
// ── ภาพรวม ──────────────────────────────────────────────────────────
// โมดูลนี้คือ "หัวใจการเงิน" ของระบบ — จัดการทุกอย่างเกี่ยวกับเงิน:
// ส่งหลักฐานชำระ, ตรวจสอบ, อนุมัติ/ปฏิเสธ, บันทึกใบเสร็จ, 
// settle การเข้าพัก (check-in/check-out), สรุปรายได้
// ⚠️ เงินทุกจำนวนเก็บเป็น "สตางค์" (cents/integer) ป้องกัน floating point
//
// ── ตารางที่เกี่ยวข้อง ──────────────────────────────────────────────
// Payment — ตารางหลักของการเงิน
//   - payment_id        : PK
//   - booking_id        : FK → Booking
//   - transaction_type  : INITIAL_PAYMENT, BALANCE, FULL_PAYMENT,
//                         WALK_IN_PAYMENT, REFUND_REQUEST, REFUND_PAYOUT
//   - direction         : IN (เงินเข้า) / OUT (เงินออก)
//   - status            : SUBMITTED → VERIFIED / REJECTED / COMPLETED
//   - amount_cents      : จำนวนเงิน (สตางค์)
//   - method            : BANK_TRANSFER, CASH, CREDIT_CARD ฯลฯ
//   - proof_image_ref   : รูปหลักฐานการชำระ
//   - idempotency_key   : ป้องกันส่งซ้ำ
//   - related_payment_id: ชี้กลับไปที่ payment ก่อนหน้า
//   - reviewed_by, reviewed_at, decision_note
//
// PaymentHold — กำหนดเวลาชำระ (hold)
//   - hold_id, booking_id, hold_type (INITIAL_PAYMENT_WINDOW)
//   - expires_at: หมดเวลาเมื่อไหร่
//   - is_active: ยังมีผลอยู่ไหม
//
// Booking, BookingRoom, Room, RoomAssignment, RoomEvent
//
// ══════════════════════════════════════════════════════════════════════
// METHODS — ฝั่งลูกค้า
// ══════════════════════════════════════════════════════════════════════
//
// ── Method: submitInitialProof(bookingId, body, principal) ──────────
// ★ ลูกค้าส่งหลักฐานชำระเงินครั้งแรก ★
// ขั้นตอน (ใน transaction):
//   1. lockOwnedBooking: ล็อค + ตรวจว่าเป็นของลูกค้า
//   2. ตรวจสถานะ = PENDING_PAYMENT
//   3. ตรวจ PaymentHold ว่ายังไม่หมดเวลา (is_active + expires_at > now)
//   4. ★ Idempotency replay check:
//      ตรวจ idempotency_key — ถ้าเคยส่งแล้ว คืนผลลัพธ์เดิม (ไม่สร้างซ้ำ)
//   5. คำนวณ expectedInitialPayment:
//      ยอดที่ต้องจ่ายงวดแรก = booking total + โปรโมชั่น(ถ้ามี)
//   6. INSERT Payment (INITIAL_PAYMENT, SUBMITTED, IN)
//   7. UPDATE Booking status → PAYMENT_REVIEW
//   8. เขียน AuditLog
// Pattern: Lock → Validate Hold → Idempotency → Insert → Transition
// BR: ต้องจ่ายภายใน hold window (30 นาที default)
// BR: Idempotency key ป้องกันส่งหลักฐานซ้ำ
//
// ── Method: resubmitProof(bookingId, body, principal) ───────────────
// ส่งหลักฐานใหม่ (หลังถูกปฏิเสธ)
// เหมือน submitInitialProof แต่:
//   - ค้นหา payment ที่ REJECTED
//   - สร้าง payment ใหม่ related_payment_id → rejected payment
//   - Booking กลับไป PAYMENT_REVIEW
//
// ══════════════════════════════════════════════════════════════════════
// METHODS — ฝั่งพนักงาน (Accounting)
// ══════════════════════════════════════════════════════════════════════
//
// ── Method: listAccounting(filters) ─────────────────────────────────
// ดึงรายการ payment สำหรับพนักงานบัญชี
// กรองตาม: status, transactionType, method, bookingId, dateFrom/To
// JOIN Booking + Customer เพื่อแสดงข้อมูล
//
// ── Method: getAccounting(paymentId) ────────────────────────────────
// ดึงข้อมูล payment เดียว + ข้อมูล booking, customer, reviewer
//
// ── Method: getProofAccess(paymentId) ───────────────────────────────
// ดึง proof_image_ref สำหรับแสดงรูปหลักฐาน
//
// ── Method: decide(paymentId, { action, note }, principal) ──────────
// ★ พนักงานอนุมัติหรือปฏิเสธหลักฐาน ★
// action='VERIFY':
//   1. Lock payment + ตรวจ SUBMITTED
//   2. UPDATE status → VERIFIED + reviewed_by + reviewed_at
//   3. ★ ตรวจว่า booking กำลังจะ settle (staySettlement):
//      - ถ้าเป็น payment สำหรับ check-in → ทำ check-in ต่อเลย
//      - ถ้าเป็น payment สำหรับ cancelled booking → handle
//   4. ถ้าไม่ใช่ settlement → UPDATE Booking PAYMENT_REVIEW → CONFIRMED
//   5. เขียน AuditLog
//
// action='REJECT':
//   1. UPDATE status → REJECTED + reason
//   2. UPDATE Booking PAYMENT_REVIEW → PENDING_PAYMENT
//   3. ★ สร้าง PaymentHold ใหม่ (ให้เวลาอีก 30 นาทีส่งใหม่)
//   4. เขียน AuditLog
// Pattern: Lock → Decide → Handle Settlement/Transition → Audit
// BR: อนุมัติแล้ว booking เป็น CONFIRMED (ถ้าไม่ใช่ settlement)
// BR: ปฏิเสธแล้วให้เวลาส่งใหม่ 30 นาที
//
// ── Method: recordReceipt(bookingId, body, principal) ───────────────
// ★ พนักงานบันทึกการรับเงิน (walk-in / เงินสด) ★
// ขั้นตอน (ใน transaction):
//   1. Lock Booking
//   2. คำนวณ outstanding = total − paid + refunded
//   3. ตรวจว่า amount ≤ outstanding
//   4. กำหนด transaction_type:
//      - ถ้ายังไม่เคยจ่ายเลย → FULL_PAYMENT หรือ WALK_IN_PAYMENT
//      - ถ้าจ่ายบางส่วนแล้ว → BALANCE
//   5. INSERT Payment (VERIFIED ทันที — ไม่ต้องรอตรวจ)
//   6. เขียน AuditLog
// Pattern: Lock → Calculate Outstanding → Insert Verified → Audit
// BR: พนักงานบันทึกได้เลย ไม่ต้องผ่านขั้นตอนอนุมัติ
//
// ══════════════════════════════════════════════════════════════════════
// METHODS — Settlement (Check-in / Check-out)
// ══════════════════════════════════════════════════════════════════════
//
// ── Method: previewSettlement(bookingId) ────────────────────────────
// แสดงตัวอย่างการ settle ก่อนทำจริง
// คำนวณ: booking total, paid amount, outstanding, rooms + assignments
//
// ── Method: settleStay(bookingId, { action, ... }, principal) ───────
// ★ ชำระเงิน + Check-in หรือ Check-out ★
// action='CHECK_IN':
//   1. validateSettlementState: ตรวจ CONFIRMED/LATE_ARRIVAL
//   2. lockSettlementAssignments: ตรวจทุกห้อง assigned + AVAILABLE
//   3. lockInventory: ล็อค rooms + assignments
//   4. ถ้ามี outstanding > 0:
//      INSERT Payment (WALK_IN_PAYMENT, VERIFIED, IN)
//   5. เปลี่ยนห้องทั้งหมด → OCCUPIED
//   6. UPDATE Booking → CHECKED_IN
//   7. Audit
//
// action='CHECK_OUT':
//   1. ตรวจ CHECKED_IN
//   2. lockInventory
//   3. ถ้ามี outstanding > 0:
//      INSERT Payment (BALANCE, SUBMITTED, IN) → Booking → PAYMENT_REVIEW
//      (ไม่ checkout ทันที — รอตรวจหลักฐาน)
//   4. ถ้า outstanding = 0:
//      ปิด assignments + queue cleaning + เปลี่ยนห้อง → NEEDS_CLEANING
//      UPDATE Booking → CHECKED_OUT
//   5. Audit
// Pattern: Validate → Lock → Pay if needed → Transition → Audit
// BR: Check-in ได้ทั้งจ่ายแล้วและจ่ายหน้างาน
// BR: Check-out ถ้ายังค้างเงิน → รอตรวจหลักฐานก่อน
//
// ══════════════════════════════════════════════════════════════════════
// METHODS — รายงาน
// ══════════════════════════════════════════════════════════════════════
//
// ── Method: financialSummary({ dateFrom, dateTo }) ──────────────────
// สรุปรายได้ตามช่วงเวลา
// GROUP BY method + transaction_type
// revenue = SUM(IN amounts) − SUM(OUT amounts)
// ใช้ Bangkok timezone สำหรับ date range
//
// ══════════════════════════════════════════════════════════════════════
// HELPERS
// ══════════════════════════════════════════════════════════════════════
//
// ── Money Helpers ───────────────────────────────────────────────────
// acceptedIncomingCents(conn, bookingId):
//   = SUM(IN + VERIFIED payments) − SUM(OUT + COMPLETED payouts)
//   = ยอดที่จ่ายแล้วจริงๆ
//
// expectedInitialPayment(conn, booking):
//   = คำนวณยอดงวดแรก (รวมโปรโมชั่นถ้ามี)
//
// ── Settlement Helpers ──────────────────────────────────────────────
// validateSettlementState(booking, action): ตรวจสถานะ booking ก่อน settle
// lockSettlementAssignments(conn, booking): ตรวจ+ล็อค assignments ทุกห้อง
// lockInventory(conn, assignments): ล็อค rooms + assignments
// settlementSelect/Record: SQL + mapping สำหรับ settlement
//
// ── Lock Helpers ────────────────────────────────────────────────────
// lockOwnedBooking(conn, bookingId, customerId): ล็อค + ตรวจ ownership
// lockBooking(conn, bookingId): ล็อค booking
//
// ── Other Helpers ───────────────────────────────────────────────────
// paymentRecord(row): แปลง DB row → API response
// validateReplay(conn, idempotencyKey, bookingId): idempotency check
// bangkokDate(): วันที่ Bangkok timezone
// bookingTypeIds: map transaction_type → type ID
//
// ── Pattern ที่ใช้ ──────────────────────────────────────────────────
// - Money in cents: ทุกจำนวนเงินเป็น integer (สตางค์)
// - centsToDecimal/decimalToCents: แปลงเฉพาะตอนแสดงผล
// - percentageOfCents: คำนวณเปอร์เซ็นต์จาก cents
// - Idempotency key: ป้องกัน duplicate payment
// - PaymentHold: กำหนดเวลาชำระ (window)
// - Snapshot pricing: ราคาถ่ายภาพตอนจอง ไม่เปลี่ยนภายหลัง
// - Settlement pattern: จ่ายเงิน + เปลี่ยนสถานะ ในรอบเดียว
// - Outstanding calc: total − paid + refunded
//
// ── FR/BR ที่เกี่ยวข้อง ─────────────────────────────────────────────
// FR: ส่งหลักฐานชำระ / ตรวจสอบ-อนุมัติ-ปฏิเสธ / บันทึกรับเงิน /
//     Settle check-in-out / สรุปรายได้
// BR: เงินเก็บเป็น cents (integer) ป้องกัน floating point
// BR: ต้องจ่ายภายใน hold window
// BR: Idempotency ป้องกันจ่ายซ้ำ
// BR: ปฏิเสธแล้วให้เวลา 30 นาทีส่งใหม่
// BR: Check-out ต้องจ่ายครบ (outstanding = 0)
// BR: ราคา snapshot ตอนจอง ไม่เปลี่ยนตามราคาปัจจุบัน
// Entity: Payment, PaymentHold, Booking, Room, RoomAssignment
// Table: Payment, PaymentHold, Booking, BookingRoom, Room,
//        RoomAssignment, RoomEvent, AuditLog
//

// SQL สำหรับ Payment, ตรวจหลักฐาน, รับชำระ และสรุปยอดที่เกี่ยวกับ Booking
import { ApiError } from "../../middleware/errors.js";
import { writeAudit } from "../auth/repository.js";
import { centsToDecimal, decimalToCents, percentageOfCents } from "../bookings/money.js";

export class PaymentsRepository {
  constructor(pool) {
    this.pool = pool;
  }

  async submitInitialProof({ bookingId, customerId, idempotencyKey, proofReference }) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const typeIds = await bookingTypeIds(connection, bookingId, customerId);
      if (typeIds.length === 0) throw notFound();
      await lockInventory(connection, typeIds);
      const booking = await lockOwnedBooking(connection, bookingId, customerId);
      if (!booking) throw notFound();
      const expected = expectedInitialPayment(booking);

      const [replayRows] = await connection.execute(`
        SELECT payment_id AS id, booking_id AS bookingId,
               related_payment_id AS relatedPaymentId,
               transaction_type AS transactionType,
               CAST(amount AS CHAR) AS amount, status,
               proof_reference AS proofReference, submitted_at AS submittedAt
        FROM Payment WHERE idempotency_key = ? FOR UPDATE
      `, [idempotencyKey]);
      if (replayRows[0]) {
        const replay = paymentRecord(replayRows[0]);
        validateReplay(replay, { bookingId, relatedPaymentId: null, ...expected });
        await connection.commit();
        return { payment: replay, replayed: true };
      }

      if (booking.status !== "PENDING_PAYMENT") {
        throw new ApiError(409, "BOOKING_PAYMENT_STATE_INVALID", "Booking is not waiting for payment proof");
      }
      if (!booking.holdActive) {
        throw new ApiError(409, "BOOKING_HOLD_EXPIRED", "Booking payment hold has expired");
      }
      const [result] = await connection.execute(`
        INSERT INTO Payment
          (booking_id, transaction_type, direction, method, amount, status,
           proof_reference, submitted_at, idempotency_key)
        VALUES (?, ?, 'IN', 'BANK_TRANSFER', ?, 'SUBMITTED', ?, CURRENT_TIMESTAMP, ?)
      `, [bookingId, expected.transactionType, expected.amount, proofReference, idempotencyKey]);
      await connection.execute(`
        UPDATE Booking
        SET status = 'PAYMENT_REVIEW', status_changed_at = CURRENT_TIMESTAMP,
            hold_expires_at = NULL
        WHERE booking_id = ?
      `, [bookingId]);
      const payment = {
        id: Number(result.insertId),
        bookingId,
        transactionType: expected.transactionType,
        amount: expected.amount,
        status: "SUBMITTED",
        proofReference
      };
      await writeAudit(connection, {
        entityType: "Payment",
        entityId: payment.id,
        action: "PAYMENT_SUBMITTED",
        actor: { type: "customer", id: customerId },
        after: payment
      });
      await writeAudit(connection, {
        entityType: "Booking",
        entityId: bookingId,
        action: "PAYMENT_REVIEW_STARTED",
        actor: { type: "customer", id: customerId },
        before: { status: booking.status },
        after: { status: "PAYMENT_REVIEW", paymentId: payment.id }
      });
      await connection.commit();
      return { payment, replayed: false };
    } catch (error) {
      await connection.rollback();
      if (error?.code === "ER_DUP_ENTRY") {
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was already used");
      }
      throw error;
    } finally {
      connection.release();
    }
  }

  async resubmitProof({ bookingId, customerId, idempotencyKey, proofReference }) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const typeIds = await bookingTypeIds(connection, bookingId, customerId);
      if (typeIds.length === 0) throw notFound();
      await lockInventory(connection, typeIds);
      const booking = await lockOwnedBooking(connection, bookingId, customerId);
      if (!booking) throw notFound();
      const expected = expectedInitialPayment(booking);
      const [rejectedRows] = await connection.execute(`
        SELECT payment_id AS id
        FROM Payment
        WHERE booking_id = ? AND status = 'REJECTED'
        ORDER BY payment_id DESC LIMIT 1 FOR UPDATE
      `, [bookingId]);
      const rejected = rejectedRows[0];
      if (!rejected) {
        throw new ApiError(409, "PAYMENT_REJECTION_REQUIRED", "No rejected proof is available for replacement");
      }
      const [replayRows] = await connection.execute(`
        SELECT payment_id AS id, booking_id AS bookingId,
               related_payment_id AS relatedPaymentId,
               transaction_type AS transactionType,
               CAST(amount AS CHAR) AS amount, status,
               proof_reference AS proofReference, submitted_at AS submittedAt
        FROM Payment WHERE idempotency_key = ? FOR UPDATE
      `, [idempotencyKey]);
      if (replayRows[0]) {
        const replay = paymentRecord(replayRows[0]);
        validateReplay(replay, {
          bookingId,
          relatedPaymentId: Number(rejected.id),
          ...expected
        });
        await connection.commit();
        return { payment: replay, replayed: true };
      }
      if (booking.status !== "PENDING_PAYMENT") {
        throw new ApiError(409, "BOOKING_PAYMENT_STATE_INVALID", "Booking is not waiting for replacement proof");
      }
      if (!booking.holdActive) {
        throw new ApiError(409, "BOOKING_HOLD_EXPIRED", "Replacement proof window has expired");
      }
      const [result] = await connection.execute(`
        INSERT INTO Payment
          (related_payment_id, booking_id, transaction_type, direction, method,
           amount, status, proof_reference, submitted_at, idempotency_key)
        VALUES (?, ?, ?, 'IN', 'BANK_TRANSFER', ?, 'SUBMITTED', ?, CURRENT_TIMESTAMP, ?)
      `, [
        rejected.id,
        bookingId,
        expected.transactionType,
        expected.amount,
        proofReference,
        idempotencyKey
      ]);
      await connection.execute(`
        UPDATE Booking
        SET status = 'PAYMENT_REVIEW', status_changed_at = CURRENT_TIMESTAMP,
            hold_expires_at = NULL
        WHERE booking_id = ?
      `, [bookingId]);
      const payment = {
        id: Number(result.insertId),
        relatedPaymentId: Number(rejected.id),
        bookingId,
        transactionType: expected.transactionType,
        amount: expected.amount,
        status: "SUBMITTED",
        proofReference
      };
      await writeAudit(connection, {
        entityType: "Payment",
        entityId: payment.id,
        action: "PAYMENT_RESUBMITTED",
        actor: { type: "customer", id: customerId },
        after: payment
      });
      await writeAudit(connection, {
        entityType: "Booking",
        entityId: bookingId,
        action: "PAYMENT_REVIEW_RESTARTED",
        actor: { type: "customer", id: customerId },
        before: { status: booking.status },
        after: { status: "PAYMENT_REVIEW", paymentId: payment.id }
      });
      await connection.commit();
      return { payment, replayed: false };
    } catch (error) {
      await connection.rollback();
      if (error?.code === "ER_DUP_ENTRY") {
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was already used");
      }
      throw error;
    } finally {
      connection.release();
    }
  }

  async listAccounting({ page, limit, status }) {
    const where = status ? "WHERE p.status = ?" : "";
    const values = status ? [status] : [];
    const [[countRow]] = await this.pool.execute(
      `SELECT COUNT(*) AS total FROM Payment p ${where}`,
      values
    );
    const [rows] = await this.pool.execute(`
      ${accountingSelect()}
      ${where}
      ORDER BY p.submitted_at DESC, p.payment_id DESC
      LIMIT ? OFFSET ?
    `, [...values, limit, (page - 1) * limit]);
    return {
      data: rows.map(accountingRecord),
      meta: { page, limit, total: Number(countRow.total) }
    };
  }

  async getAccounting(paymentId) {
    const [rows] = await this.pool.execute(`
      ${accountingSelect()}
      WHERE p.payment_id = ? LIMIT 1
    `, [paymentId]);
    if (!rows[0]) throw new ApiError(404, "PAYMENT_NOT_FOUND", "Payment was not found");
    return accountingRecord(rows[0]);
  }

  async getProofAccess(paymentId) {
    const [rows] = await this.pool.execute(`
      SELECT p.proof_reference AS proofReference, b.customer_id AS customerId
      FROM Payment p JOIN Booking b ON b.booking_id = p.booking_id
      WHERE p.payment_id = ? AND p.proof_reference IS NOT NULL LIMIT 1
    `, [paymentId]);
    if (!rows[0]) return null;
    return { ...rows[0], customerId: Number(rows[0].customerId) };
  }

  async decide({ paymentId, employeeId, decision, reason }) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [references] = await connection.execute(
        "SELECT booking_id AS bookingId FROM Payment WHERE payment_id = ? LIMIT 1",
        [paymentId]
      );
      if (!references[0]) throw new ApiError(404, "PAYMENT_NOT_FOUND", "Payment was not found");
      const bookingId = Number(references[0].bookingId);
      const [bookingRows] = await connection.execute(`
        SELECT booking_id AS id, status, hold_expires_at AS holdExpiresAt
        FROM Booking WHERE booking_id = ? FOR UPDATE
      `, [bookingId]);
      const booking = bookingRows[0];
      const [paymentRows] = await connection.execute(`
        SELECT payment_id AS id, transaction_type AS transactionType,
               status, verified_by AS verifiedBy,
               verified_at AS verifiedAt, rejection_reason AS rejectionReason
        FROM Payment WHERE payment_id = ? FOR UPDATE
      `, [paymentId]);
      const payment = paymentRows[0];
      if (!payment) throw new ApiError(404, "PAYMENT_NOT_FOUND", "Payment was not found");
      if (payment.status === decision) {
        await connection.commit();
        return {
          data: decisionResponse(paymentId, bookingId, payment, booking),
          replayed: true
        };
      }
      const staySettlement = ["BALANCE", "SERVICE_PAYMENT"].includes(payment.transactionType)
        && ["CHECKED_IN", "CHECKED_OUT"].includes(booking.status);
      const cancelledBookingPayment = booking.status === "CANCELLED"
        && ["PAYMENT", "DEPOSIT", "FULL_PAYMENT"].includes(payment.transactionType);
      const shouldTransitionBooking = !staySettlement && !cancelledBookingPayment;
      if (payment.status !== "SUBMITTED"
          || (!staySettlement && !cancelledBookingPayment && booking.status !== "PAYMENT_REVIEW")) {
        throw new ApiError(409, "PAYMENT_DECISION_CONFLICT", "Payment has already been decided");
      }

      if (decision === "VERIFIED") {
        await connection.execute(`
          UPDATE Payment
          SET status = 'VERIFIED', verified_by = ?, verified_at = CURRENT_TIMESTAMP
          WHERE payment_id = ?
        `, [employeeId, paymentId]);
        if (shouldTransitionBooking) {
          await connection.execute(`
            UPDATE Booking
            SET status = 'CONFIRMED', status_changed_at = CURRENT_TIMESTAMP,
                status_changed_by = ?, hold_expires_at = NULL
            WHERE booking_id = ?
          `, [employeeId, bookingId]);
        }
      } else {
        await connection.execute(`
          UPDATE Payment
          SET status = 'REJECTED', verified_by = ?, verified_at = CURRENT_TIMESTAMP,
              rejection_reason = ?
          WHERE payment_id = ?
        `, [employeeId, reason, paymentId]);
        if (shouldTransitionBooking) {
          await connection.execute(`
            UPDATE Booking
            SET status = 'PENDING_PAYMENT', status_changed_at = CURRENT_TIMESTAMP,
                status_changed_by = ?,
                hold_expires_at = DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 30 MINUTE)
            WHERE booking_id = ?
          `, [employeeId, bookingId]);
        }
      }
      const [[afterPayment]] = await connection.execute(`
        SELECT payment_id AS id, status, verified_by AS verifiedBy,
               verified_at AS verifiedAt, rejection_reason AS rejectionReason
        FROM Payment WHERE payment_id = ?
      `, [paymentId]);
      const [[afterBooking]] = await connection.execute(`
        SELECT booking_id AS id, status, hold_expires_at AS holdExpiresAt
        FROM Booking WHERE booking_id = ?
      `, [bookingId]);
      await writeAudit(connection, {
        entityType: "Payment",
        entityId: paymentId,
        action: decision === "VERIFIED" ? "PAYMENT_VERIFIED" : "PAYMENT_REJECTED",
        actor: { type: "employee", id: employeeId },
        before: { status: payment.status },
        after: { status: afterPayment.status },
        reason
      });
      if (shouldTransitionBooking) {
        await writeAudit(connection, {
          entityType: "Booking",
          entityId: bookingId,
          action: decision === "VERIFIED" ? "BOOKING_CONFIRMED" : "PAYMENT_RETRY_OPENED",
          actor: { type: "employee", id: employeeId },
          before: { status: booking.status },
          after: { status: afterBooking.status, holdExpiresAt: afterBooking.holdExpiresAt },
          reason
        });
      } else if (cancelledBookingPayment) {
        await writeAudit(connection, {
          entityType: "Booking",
          entityId: bookingId,
          action: decision === "VERIFIED"
            ? "CANCELLED_BOOKING_PAYMENT_VERIFIED"
            : "CANCELLED_BOOKING_PAYMENT_REJECTED",
          actor: { type: "employee", id: employeeId },
          before: { status: "CANCELLED", paymentStatus: payment.status },
          after: { status: "CANCELLED", paymentStatus: afterPayment.status },
          reason
        });
      }
      await connection.commit();
      return {
        data: decisionResponse(paymentId, bookingId, afterPayment, afterBooking),
        replayed: false
      };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async recordReceipt({ bookingId, employeeId, amount, method, idempotencyKey }) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [bookingRows] = await connection.execute(`
        SELECT booking_id AS id, status, channel,
               CAST(total_snapshot AS CHAR) AS total
        FROM Booking WHERE booking_id = ? FOR UPDATE
      `, [bookingId]);
      const booking = bookingRows[0];
      if (!booking) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");
      const [replayRows] = await connection.execute(`
        SELECT payment_id AS id, booking_id AS bookingId,
               transaction_type AS transactionType, method,
               CAST(amount AS CHAR) AS amount, status,
               submitted_at AS submittedAt, verified_at AS verifiedAt
        FROM Payment WHERE idempotency_key = ? FOR UPDATE
      `, [idempotencyKey]);
      const paidCents = await acceptedIncomingCents(connection, bookingId);
      const totalCents = decimalToCents(booking.total);
      if (replayRows[0]) {
        const replay = receiptRecord(replayRows[0], totalCents, paidCents);
        if (replay.bookingId !== bookingId || replay.amount !== centsToDecimal(decimalToCents(amount))
            || replay.method !== method || replay.status !== "VERIFIED"
            || !["BALANCE", "FULL_PAYMENT"].includes(replay.transactionType)) {
          throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was used for different payment input");
        }
        await connection.commit();
        return { payment: replay, replayed: true };
      }
      if (!["CONFIRMED", "LATE_ARRIVAL", "CHECKED_IN"].includes(booking.status)) {
        throw new ApiError(409, "BOOKING_PAYMENT_STATE_INVALID", "Booking cannot receive a payment in its current state");
      }
      const amountCents = decimalToCents(amount);
      const outstandingCents = Math.max(0, totalCents - paidCents);
      if (amountCents > outstandingCents) {
        throw new ApiError(409, "PAYMENT_EXCEEDS_OUTSTANDING", "Payment exceeds the booking outstanding amount");
      }
      const transactionType = booking.channel === "WALK_IN"
        && paidCents === 0 && amountCents === totalCents
        ? "FULL_PAYMENT"
        : "BALANCE";
      const normalizedAmount = centsToDecimal(amountCents);
      const [result] = await connection.execute(`
        INSERT INTO Payment
          (booking_id, transaction_type, direction, verified_by, method, amount,
           status, submitted_at, verified_at, idempotency_key)
        VALUES (?, ?, 'IN', ?, ?, ?, 'VERIFIED', CURRENT_TIMESTAMP,
                CURRENT_TIMESTAMP, ?)
      `, [bookingId, transactionType, employeeId, method, normalizedAmount, idempotencyKey]);
      const payment = {
        id: Number(result.insertId),
        bookingId,
        transactionType,
        method,
        amount: normalizedAmount,
        status: "VERIFIED",
        outstanding: centsToDecimal(outstandingCents - amountCents)
      };
      await writeAudit(connection, {
        entityType: "Payment",
        entityId: payment.id,
        action: "PAYMENT_RECEIVED",
        actor: { type: "employee", id: employeeId },
        after: payment
      });
      await connection.commit();
      return { payment, replayed: false };
    } catch (error) {
      await connection.rollback();
      if (error?.code === "ER_DUP_ENTRY") {
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was already used");
      }
      throw error;
    } finally {
      connection.release();
    }
  }

  async previewSettlement({ bookingCode, action }) {
    const [rows] = await this.pool.execute(`${settlementSelect()}
      WHERE b.booking_code = ? LIMIT 1`, [bookingCode]);
    if (!rows[0]) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");
    const booking = settlementRecord(rows[0], action);
    validateSettlementState(booking, action);
    const [rooms] = await this.pool.execute(`
      SELECT br.booking_room_id AS bookingRoomId, br.room_type_id AS roomTypeId,
             br.guest_count AS guestCount, r.room_id AS id,
             r.room_code AS roomCode, r.current_status AS status,
             rt.type_name AS roomType
      FROM BookingRoom br
      LEFT JOIN RoomAssignment ra ON ra.assignment_id = (
        SELECT MAX(candidate.assignment_id) FROM RoomAssignment candidate
        WHERE candidate.booking_room_id = br.booking_room_id
          AND candidate.effective_to > candidate.effective_from
      )
      LEFT JOIN Room r ON r.room_id = ra.room_id
      LEFT JOIN RoomType rt ON rt.room_type_id = br.room_type_id
      WHERE br.booking_id = ? ORDER BY br.booking_room_id
    `, [booking.id]);
    return { ...booking, rooms: rooms.map(roomRecord) };
  }

  async settleStay({ bookingId, action, employeeId, method, reference, idempotencyKey, proofReference }) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [bookingRows] = await connection.execute(`${settlementSelect()}
        WHERE b.booking_id = ? FOR UPDATE`, [bookingId]);
      if (!bookingRows[0]) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");
      const booking = settlementRecord(bookingRows[0], action);

      const [replayRows] = idempotencyKey ? await connection.execute(`
        SELECT payment_id AS id, auto_check_result AS resultData
        FROM Payment WHERE idempotency_key = ? FOR UPDATE
      `, [idempotencyKey]) : [[]];
      if (replayRows[0]) {
        let stored;
        try { stored = JSON.parse(replayRows[0].resultData); } catch { stored = null; }
        if (!stored || stored.action !== action
            || Number(stored.data?.booking?.id) !== bookingId) {
          throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was used for different settlement input");
        }
        await connection.commit();
        return { data: stored.data, replayed: true };
      }

      validateSettlementState(booking, action);
      if (action === "CHECK_IN") {
        const today = bangkokDate(new Date());
        if (today < booking.checkIn || today >= booking.checkOut) {
          throw new ApiError(409, "CHECK_IN_DATE_INVALID", "Check-in is outside the booked stay");
        }
      }
      const assignments = await lockSettlementAssignments(connection, bookingId);
      if (assignments.length !== booking.roomCount
          || new Set(assignments.map(({ bookingRoomId }) => bookingRoomId)).size !== booking.roomCount) {
        throw new ApiError(409, "ROOM_ASSIGNMENT_INCOMPLETE", "Every booked room must have one active assignment");
      }
      const expectedRoomStatus = action === "CHECK_IN" ? "AVAILABLE" : "OCCUPIED";
      if (assignments.some(({ status }) => status !== expectedRoomStatus)) {
        throw new ApiError(409, "ROOM_ASSIGNMENT_CONFLICT", "Assigned room status does not match this action");
      }

      const amount = action === "CHECK_IN" ? booking.roomDue : booking.serviceDue;
      const amountCents = decimalToCents(amount);
      let payment = null;
      if (amountCents > 0) {
        if (!method || !idempotencyKey || !proofReference) {
          throw new ApiError(400, "PAYMENT_DETAILS_REQUIRED", "Payment details and proof are required when a balance is due");
        }
        const transactionType = action === "CHECK_IN" ? "BALANCE" : "SERVICE_PAYMENT";
        const [insert] = await connection.execute(`
          INSERT INTO Payment
            (booking_id, transaction_type, direction, method, amount,
             status, proof_reference, submitted_at, auto_check_result, idempotency_key)
          VALUES (?, ?, 'IN', ?, ?, 'SUBMITTED', ?, CURRENT_TIMESTAMP, '{}', ?)
        `, [bookingId, transactionType, method, amount, proofReference, idempotencyKey]);
        const reference = `SYS-PAY-${insert.insertId}`;
        payment = {
          id: Number(insert.insertId), bookingId, transactionType, method,
          amount, status: "SUBMITTED", proofReference, reference
        };
      }

      const nextStatus = action === "CHECK_IN" ? "CHECKED_IN" : "CHECKED_OUT";
      const roomStatus = action === "CHECK_IN" ? "OCCUPIED" : "NEEDS_CLEANING";
      for (const assignment of assignments) {
        if (action === "CHECK_OUT") {
          await connection.execute(
            "UPDATE RoomAssignment SET effective_to = CURRENT_TIMESTAMP WHERE assignment_id = ?",
            [assignment.assignmentId]
          );
          await connection.execute(`
            INSERT INTO RoomEvent
              (room_id, booking_room_id, event_type, status, employee_id, reason)
            VALUES (?, ?, 'CLEANING_QUEUED', 'QUEUED', ?, 'Guest checked out')
          `, [assignment.id, assignment.bookingRoomId, employeeId]);
        }
        await connection.execute(`
          UPDATE Room SET current_status = ?, status_changed_at = CURRENT_TIMESTAMP,
            status_changed_by = ?, status_reason = ?, status_version = status_version + 1
          WHERE room_id = ?
        `, [roomStatus, employeeId, action === "CHECK_IN" ? "Guest checked in" : "Guest checked out", assignment.id]);
      }
      const actionColumn = action === "CHECK_IN"
        ? "actual_check_in_at = CURRENT_TIMESTAMP, checked_in_by"
        : "actual_check_out_at = CURRENT_TIMESTAMP, checked_out_by";
      await connection.execute(`
        UPDATE Booking SET status = ?, status_changed_at = CURRENT_TIMESTAMP,
          status_changed_by = ?, ${actionColumn} = ? WHERE booking_id = ?
      `, [nextStatus, employeeId, employeeId, bookingId]);
      const data = {
        payment,
        booking: { id: bookingId, code: booking.bookingCode, status: nextStatus },
        rooms: assignments.map((room) => ({ id: room.id, roomCode: room.roomCode, status: roomStatus }))
      };
      if (payment) {
        await connection.execute(
          "UPDATE Payment SET auto_check_result = ? WHERE payment_id = ?",
          [JSON.stringify({ action, reference: payment.reference, data }), payment.id]
        );
        await writeAudit(connection, {
          entityType: "Payment", entityId: payment.id, action: "SETTLEMENT_SUBMITTED",
          actor: { type: "employee", id: employeeId }, after: payment
        });
      }
      await writeAudit(connection, {
        entityType: "Booking", entityId: bookingId, action: nextStatus,
        actor: { type: "employee", id: employeeId },
        before: { status: booking.status }, after: data
      });
      await connection.commit();
      return { data, replayed: false };
    } catch (error) {
      await connection.rollback();
      if (error?.code === "ER_DUP_ENTRY") {
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was already used");
      }
      throw error;
    } finally {
      connection.release();
    }
  }

  async financialSummary({ from, to }) {
    const connection = await this.pool.getConnection();
    let previousTimeZone;
    try {
      const [[session]] = await connection.query("SELECT @@session.time_zone AS timeZone");
      previousTimeZone = session.timeZone;
      await connection.query("SET time_zone = '+00:00'");
      await connection.beginTransaction();
      const periodWhere = `p.direction = 'IN'
        AND p.status IN ('VERIFIED', 'APPROVED', 'COMPLETED')
        AND DATE(CONVERT_TZ(p.submitted_at, '+00:00', '+07:00')) BETWEEN ? AND ?`;
      const [[totalRow]] = await connection.execute(`
        SELECT CAST(COALESCE(SUM(p.amount), 0) AS CHAR) AS incomingTotal,
               COUNT(*) AS paymentCount
        FROM Payment p WHERE ${periodWhere}
      `, [from, to]);
      const [methods] = await connection.execute(`
        SELECT p.method, CAST(SUM(p.amount) AS CHAR) AS amount, COUNT(*) AS count
        FROM Payment p WHERE ${periodWhere}
        GROUP BY p.method ORDER BY p.method
      `, [from, to]);
      const [types] = await connection.execute(`
        SELECT p.transaction_type AS transactionType,
               CAST(SUM(p.amount) AS CHAR) AS amount, COUNT(*) AS count
        FROM Payment p WHERE ${periodWhere}
        GROUP BY p.transaction_type ORDER BY p.transaction_type
      `, [from, to]);
      await connection.commit();
      return {
        data: {
          from,
          to,
          incomingTotal: totalRow.incomingTotal,
          paymentCount: Number(totalRow.paymentCount),
          byMethod: methods.map((row) => ({ ...row, count: Number(row.count) })),
          byTransactionType: types.map((row) => ({ ...row, count: Number(row.count) }))
        }
      };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      let reusable = true;
      if (previousTimeZone) {
        await connection.query("SET time_zone = ?", [previousTimeZone]).catch(() => {
          reusable = false;
          connection.destroy();
        });
      }
      if (reusable) connection.release();
    }
  }
}

async function acceptedIncomingCents(connection, bookingId) {
  const [[row]] = await connection.execute(`
    SELECT CAST(COALESCE(SUM(amount), 0) AS CHAR) AS paid
    FROM Payment
    WHERE booking_id = ? AND direction = 'IN'
      AND status IN ('VERIFIED', 'APPROVED', 'COMPLETED')
  `, [bookingId]);
  return decimalToCents(row.paid);
}

function settlementSelect() {
  return `SELECT b.booking_id AS id, b.booking_code AS bookingCode, b.status,
                 DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,
                 DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,
                 CAST(b.room_subtotal_snapshot AS CHAR) AS roomSubtotal,
                 CAST(b.discount_total_snapshot AS CHAR) AS discountTotal,
                 CAST(b.service_subtotal_snapshot AS CHAR) AS serviceSubtotal,
                 c.full_name AS customerName, c.phone AS customerPhone,
                 (SELECT COUNT(*) FROM BookingRoom br WHERE br.booking_id = b.booking_id) AS roomCount,
                 CAST(COALESCE((SELECT SUM(p.amount) FROM Payment p
                   WHERE p.booking_id = b.booking_id AND p.direction = 'IN'
                     AND p.status IN ('VERIFIED', 'APPROVED', 'COMPLETED')
                     AND p.transaction_type <> 'SERVICE_PAYMENT'), 0) AS CHAR) AS roomPaid,
                 CAST(COALESCE((SELECT SUM(p.amount) FROM Payment p
                   WHERE p.booking_id = b.booking_id AND p.direction = 'IN'
                     AND p.status IN ('VERIFIED', 'APPROVED', 'COMPLETED')
                     AND p.transaction_type = 'SERVICE_PAYMENT'), 0) AS CHAR) AS servicePaid
          FROM Booking b JOIN Customer c ON c.customer_id = b.customer_id`;
}

function settlementRecord(row, action) {
  const roomNetCents = Math.max(0,
    decimalToCents(row.roomSubtotal ?? "0") - decimalToCents(row.discountTotal ?? "0"));
  const roomDueCents = Math.max(0, roomNetCents - decimalToCents(row.roomPaid));
  const serviceDueCents = Math.max(0,
    decimalToCents(row.serviceSubtotal ?? "0") - decimalToCents(row.servicePaid));
  return {
    id: Number(row.id), bookingCode: row.bookingCode, status: row.status,
    checkIn: row.checkIn, checkOut: row.checkOut, roomCount: Number(row.roomCount),
    customer: { name: row.customerName, phone: row.customerPhone },
    roomDue: centsToDecimal(roomDueCents), serviceDue: centsToDecimal(serviceDueCents),
    amountDue: centsToDecimal(action === "CHECK_IN" ? roomDueCents : serviceDueCents)
  };
}

function validateSettlementState(booking, action) {
  const allowed = action === "CHECK_IN"
    ? ["CONFIRMED", "LATE_ARRIVAL"]
    : ["CHECKED_IN"];
  if (!allowed.includes(booking.status)) {
    const message = action === "CHECK_IN"
      ? booking.status === "CHECKED_IN"
        ? "This booking has already been checked in"
        : `Booking cannot be checked in while its status is ${booking.status}`
      : booking.status === "CHECKED_OUT"
        ? "This booking has already been checked out"
        : `Booking cannot be checked out while its status is ${booking.status}`;
    throw new ApiError(409, "BOOKING_TRANSITION_INVALID",
      message);
  }
}

async function lockSettlementAssignments(connection, bookingId) {
  const [rows] = await connection.execute(`
    SELECT ra.assignment_id AS assignmentId, ra.booking_room_id AS bookingRoomId,
           r.room_id AS id, r.room_code AS roomCode, r.current_status AS status
    FROM BookingRoom br
    JOIN RoomAssignment ra ON ra.assignment_id = (
      SELECT MAX(candidate.assignment_id) FROM RoomAssignment candidate
      WHERE candidate.booking_room_id = br.booking_room_id
        AND candidate.effective_to > candidate.effective_from
    )
    JOIN Room r ON r.room_id = ra.room_id
    WHERE br.booking_id = ? ORDER BY br.booking_room_id FOR UPDATE
  `, [bookingId]);
  return rows.map((row) => ({
    assignmentId: Number(row.assignmentId), bookingRoomId: Number(row.bookingRoomId),
    id: Number(row.id), roomCode: row.roomCode, status: row.status
  }));
}

function roomRecord(row) {
  return {
    id: row.id == null ? null : Number(row.id),
    bookingRoomId: Number(row.bookingRoomId),
    roomTypeId: Number(row.roomTypeId),
    roomType: row.roomType,
    guestCount: Number(row.guestCount),
    roomCode: row.roomCode,
    status: row.status
  };
}

function bangkokDate(value) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(value);
}

function receiptRecord(row, totalCents, paidCents) {
  return {
    id: Number(row.id),
    bookingId: Number(row.bookingId),
    transactionType: row.transactionType,
    method: row.method,
    amount: row.amount,
    status: row.status,
    submittedAt: row.submittedAt,
    verifiedAt: row.verifiedAt,
    outstanding: centsToDecimal(Math.max(0, totalCents - paidCents))
  };
}

function decisionResponse(paymentId, bookingId, payment, booking) {
  return {
    payment: {
      id: paymentId,
      status: payment.status,
      verifiedBy: payment.verifiedBy == null ? null : Number(payment.verifiedBy),
      verifiedAt: payment.verifiedAt,
      rejectionReason: payment.rejectionReason
    },
    booking: {
      id: bookingId,
      status: booking.status,
      holdExpiresAt: booking.holdExpiresAt
    }
  };
}

function accountingSelect() {
  return `SELECT p.payment_id AS id, p.related_payment_id AS relatedPaymentId,
                 p.transaction_type AS transactionType, p.direction, p.method,
                 CAST(p.amount AS CHAR) AS amount, p.status,
                 p.submitted_at AS submittedAt, p.verified_at AS verifiedAt,
                 p.rejection_reason AS rejectionReason,
                 b.booking_id AS bookingId, b.booking_code AS bookingCode,
                 b.status AS bookingStatus, b.channel AS bookingChannel,
                 DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,
                 DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,
                 c.customer_id AS customerId, c.full_name AS customerName,
                 c.email AS customerEmail, c.phone AS customerPhone
          FROM Payment p
          JOIN Booking b ON b.booking_id = p.booking_id
          JOIN Customer c ON c.customer_id = b.customer_id`;
}

function accountingRecord(row) {
  return {
    id: Number(row.id),
    relatedPaymentId: row.relatedPaymentId == null ? null : Number(row.relatedPaymentId),
    transactionType: row.transactionType,
    direction: row.direction,
    method: row.method,
    amount: row.amount,
    status: row.status,
    submittedAt: row.submittedAt,
    verifiedAt: row.verifiedAt,
    rejectionReason: row.rejectionReason,
    proofUrl: `/api/payments/${Number(row.id)}/proof`,
    booking: {
      id: Number(row.bookingId),
      code: row.bookingCode,
      status: row.bookingStatus,
      channel: row.bookingChannel,
      checkIn: row.checkIn,
      checkOut: row.checkOut
    },
    customer: {
      id: Number(row.customerId),
      name: row.customerName,
      email: row.customerEmail,
      phone: row.customerPhone
    }
  };
}

async function bookingTypeIds(connection, bookingId, customerId) {
  const [rows] = await connection.execute(`
    SELECT DISTINCT br.room_type_id AS roomTypeId
    FROM Booking b JOIN BookingRoom br ON br.booking_id = b.booking_id
    WHERE b.booking_id = ? AND b.customer_id = ?
    ORDER BY br.room_type_id
  `, [bookingId, customerId]);
  return rows.map(({ roomTypeId }) => Number(roomTypeId));
}

async function lockInventory(connection, typeIds) {
  const placeholders = typeIds.map(() => "?").join(", ");
  await connection.execute(`
    SELECT room_type_id FROM RoomType
    WHERE room_type_id IN (${placeholders}) ORDER BY room_type_id FOR UPDATE
  `, typeIds);
  await connection.execute(`
    SELECT room_id FROM Room
    WHERE room_type_id IN (${placeholders}) ORDER BY room_id FOR UPDATE
  `, typeIds);
}

async function lockOwnedBooking(connection, bookingId, customerId) {
  const [rows] = await connection.execute(`
    SELECT booking_id AS id, status,
           CAST(room_subtotal_snapshot AS CHAR) AS roomSubtotal,
           CAST(discount_total_snapshot AS CHAR) AS discountTotal,
           CAST(deposit_rate AS CHAR) AS depositRate,
           (hold_expires_at > CURRENT_TIMESTAMP) AS holdActive
    FROM Booking
    WHERE booking_id = ? AND customer_id = ?
    FOR UPDATE
  `, [bookingId, customerId]);
  if (!rows[0]) return null;
  return { ...rows[0], id: Number(rows[0].id), holdActive: Boolean(rows[0].holdActive) };
}

function expectedInitialPayment(booking) {
  const totalCents = Math.max(0,
    decimalToCents(booking.roomSubtotal ?? "0") - decimalToCents(booking.discountTotal ?? "0"));
  if (totalCents === 0) {
    throw new ApiError(409, "BOOKING_PAYMENT_NOT_REQUIRED", "Booking does not require payment");
  }
  const dueCents = Math.max(1, percentageOfCents(totalCents, booking.depositRate));
  return {
    amount: centsToDecimal(dueCents),
    transactionType: booking.depositRate === "100.00" ? "FULL_PAYMENT" : "DEPOSIT"
  };
}

function paymentRecord(row) {
  return {
    id: Number(row.id),
    relatedPaymentId: row.relatedPaymentId == null ? null : Number(row.relatedPaymentId),
    bookingId: Number(row.bookingId),
    transactionType: row.transactionType,
    amount: row.amount,
    status: row.status,
    proofReference: row.proofReference,
    submittedAt: row.submittedAt
  };
}

function validateReplay(replay, expected) {
  if (replay.bookingId !== expected.bookingId
      || replay.relatedPaymentId !== expected.relatedPaymentId
      || replay.transactionType !== expected.transactionType
      || replay.amount !== expected.amount) {
    throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was used for different payment input");
  }
}

function notFound() {
  return new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");
}
