/**
 * โครงสร้างไฟล์: api/modules/chat/repository.js
 * หน้าที่: ติดต่อฐานข้อมูลของโมดูล ข้อความสนทนา
 * ลำดับการทำงาน: รับคำสั่งจาก service → ทำ SQL/transaction → คืนข้อมูลจากฐานข้อมูล
 */

// ╔════════════════════════════════════════════════════════════════════╗
// ║               คำอธิบายโมดูล Chat Repository (ภาษาไทย)               ║
// ╚════════════════════════════════════════════════════════════════════╝
//
// ── ภาพรวม ──────────────────────────────────────────────────────────
// โมดูลนี้จัดการ "แชท" ระหว่างลูกค้ากับพนักงาน ผ่านตาราง ChatMessage
// รองรับ: อ่านข้อความ, ส่งข้อความ, ลบข้อความ(soft delete), ดูรายการสนทนา
//
// ── ตารางที่เกี่ยวข้อง ──────────────────────────────────────────────
// ChatMessage — เก็บข้อความแชททั้งหมด
//   - chat_message_id  : PK
//   - customer_id      : ลูกค้าเจ้าของสนทนา (FK → Customer)
//   - sender_type      : 'CUSTOMER' หรือ 'EMPLOYEE'
//   - sender_employee_id : ID พนักงานผู้ส่ง (null ถ้าลูกค้าส่ง)
//   - message_text     : เนื้อหาข้อความ
//   - is_read          : อ่านแล้วหรือยัง (0/1)
//   - is_deleted       : ถูกลบหรือยัง (soft delete, 0/1)
//   - created_at       : เวลาส่ง
//
// Employee — ใช้ JOIN ดึงชื่อพนักงานผู้ส่ง (first_name, last_name)
// Customer — ตรวจสอบว่าลูกค้ามีตัวตนก่อนส่งข้อความ
//
// ── Method: messages(customerId, cursor, principal) ──────────────────
// อ่านข้อความของลูกค้าคนนึง + mark as read อัตโนมัติ
// ขั้นตอน (ใน transaction):
//   1. UPDATE ข้อความที่ยังไม่อ่าน → is_read = 1
//      (ถ้า principal เป็น CUSTOMER → mark ที่ EMPLOYEE ส่ง, และกลับกัน)
//   2. SELECT ข้อความทั้งหมดหลัง cursor (เรียงจากเก่าไปใหม่)
//   3. ตรวจ is_deleted → ถ้าถูกลบจะแสดง '[ข้อความถูกลบโดยเจ้าหน้าที่]'
// Pattern: Transaction → UPDATE แล้ว SELECT ในรอบเดียว
//
// ── Method: send(customerId, text, principal) ────────────────────────
// ส่งข้อความใหม่
// ขั้นตอน (ใน transaction):
//   1. ตรวจว่า customer_id มีตัวตนในตาราง Customer
//   2. INSERT ข้อความลง ChatMessage
//   3. เขียน AuditLog (writeAudit) บันทึกว่าใครส่งอะไร
// Pattern: Validate → Insert → Audit
//
// ── Method: deleteMessage(messageId, principal) ─────────────────────
// ลบข้อความแบบ Soft Delete (ไม่ลบจริง)
// ขั้นตอน (ใน transaction):
//   1. ดึงข้อความ + lock (FOR UPDATE)
//   2. ถ้าไม่เจอ → 404
//   3. UPDATE is_deleted=1, เปลี่ยน message_text เป็น '[ข้อความถูกลบโดยเจ้าหน้าที่]'
//   4. เขียน AuditLog
// Pattern: Lock → Validate → Soft Delete → Audit
// BR: ไม่ลบข้อมูลจริง เก็บหลักฐานไว้ตรวจสอบ
//
// ── Method: conversations(principal) ────────────────────────────────
// ดึงรายการสนทนาทั้งหมด (สำหรับพนักงาน)
// ขั้นตอน:
//   1. GROUP BY customer_id → นับ unread + ดึง lastMessage
//   2. JOIN Customer เพื่อดึงชื่อลูกค้า
//   3. เรียงตาม lastMessageAt DESC (สนทนาล่าสุดก่อน)
// คืน: [{customerId, name, unreadCount, lastMessage, lastMessageAt}]
//
// ── MESSAGE_SELECT ──────────────────────────────────────────────────
// SQL constant ที่ใช้ร่วมกัน — JOIN Employee เพื่อดึงชื่อพนักงานผู้ส่ง
// ถ้า is_deleted=1 → แสดง '[ข้อความถูกลบโดยเจ้าหน้าที่]' แทนข้อความจริง
//
// ── FR/BR ที่เกี่ยวข้อง ─────────────────────────────────────────────
// FR: ส่งข้อความหาพนักงาน / พนักงานตอบลูกค้า
// BR: ข้อความที่ลบต้องแสดงข้อความแทน (soft delete)
// BR: ทุกการส่ง/ลบต้องบันทึก AuditLog
// Entity: ChatMessage, Customer, Employee
// Table: ChatMessage, Customer, Employee, AuditLog
//

// SQL สำหรับข้อความ ChatMessage รวมการอ่าน ส่ง และลบข้อความแบบเก็บประวัติ
import { ApiError } from "../../middleware/errors.js";
import { writeAudit } from "../auth/repository.js";

export class ChatRepository {
  constructor(pool) { this.pool = pool; }

  async messages(customerId, { after, limit }, reader) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [customer] = await connection.execute(
        "SELECT customer_id AS id FROM Customer WHERE customer_id = ? AND active = TRUE FOR UPDATE",
        [customerId]
      );
      if (!customer[0]) throw new ApiError(404, "CUSTOMER_NOT_FOUND", "Customer was not found");
      await connection.execute(
        "UPDATE ChatMessage SET read_at = CURRENT_TIMESTAMP WHERE customer_id = ? AND read_at IS NULL AND sender_type = ?",
        [customerId, reader === "EMPLOYEE" ? "CUSTOMER" : "EMPLOYEE"]
      );
      const [rows] = await connection.execute(
        `${MESSAGE_SELECT} WHERE m.customer_id = ? AND m.message_id > ? ORDER BY m.message_id LIMIT ?`,
        [customerId, after, limit]
      );
      await connection.commit();
      return rows.map(record);
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async send(customerId, senderType, employeeId, input, principal) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [customer] = await connection.execute(
        "SELECT customer_id AS id FROM Customer WHERE customer_id = ? AND active = TRUE FOR UPDATE",
        [customerId]
      );
      if (!customer[0]) throw new ApiError(404, "CUSTOMER_NOT_FOUND", "Customer was not found");
      const [result] = await connection.execute(
        "INSERT INTO ChatMessage (customer_id, sender_type, sender_employee_id, message_text) VALUES (?, ?, ?, ?)",
        [customerId, senderType, employeeId, input.message]
      );
      const response = {
        id: Number(result.insertId), customerId, senderType, message: input.message,
        sentAt: new Date(), readAt: null
      };
      await writeAudit(connection, {
        entityType: "ChatMessage", entityId: response.id, action: "CHAT_MESSAGE_SENT",
        actor: { type: principal.type, id: principal.id },
        after: { id: response.id, customerId, senderType }
      });
      await connection.commit();
      return response;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async deleteMessage(customerId, messageId, principal) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute(
        "SELECT message_id AS id, sender_type AS senderType FROM ChatMessage WHERE message_id = ? AND customer_id = ? FOR UPDATE",
        [messageId, customerId]
      );
      const message = rows[0];
      if (!message) throw new ApiError(404, "CHAT_MESSAGE_NOT_FOUND", "Chat message was not found");
      await connection.execute(
        "UPDATE ChatMessage SET message_text = '[ข้อความถูกลบโดยเจ้าหน้าที่]' WHERE message_id = ? AND customer_id = ?",
        [messageId, customerId]
      );
      await writeAudit(connection, {
        entityType: "ChatMessage", entityId: messageId, action: "CHAT_MESSAGE_DELETED",
        actor: { type: principal.type, id: principal.id },
        before: { customerId, senderType: message.senderType },
        after: { deleted: true }
      });
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async conversations({ page, limit }) {
    const [[count]] = await this.pool.execute(
      "SELECT COUNT(DISTINCT customer_id) AS total FROM ChatMessage"
    );
    const [rows] = await this.pool.execute(`
      SELECT c.customer_id AS customerId, c.full_name AS customerName, c.email,
             MAX(m.sent_at) AS lastMessageAt,
             SUM(m.sender_type = 'CUSTOMER' AND m.read_at IS NULL) AS unreadCount,
             (SELECT x.message_text FROM ChatMessage x WHERE x.customer_id = c.customer_id
              ORDER BY x.message_id DESC LIMIT 1) AS lastMessage
      FROM ChatMessage m JOIN Customer c ON c.customer_id = m.customer_id
      GROUP BY c.customer_id, c.full_name, c.email
      ORDER BY lastMessageAt DESC LIMIT ? OFFSET ?
    `, [limit, (page - 1) * limit]);
    return {
      data: rows.map(row => ({ ...row, customerId: Number(row.customerId), unreadCount: Number(row.unreadCount) })),
      meta: { page, limit, total: Number(count.total) }
    };
  }
}

const MESSAGE_SELECT = `
  SELECT m.message_id AS id, m.customer_id AS customerId, m.sender_type AS senderType,
         m.sender_employee_id AS senderEmployeeId, m.message_text AS message,
         (m.message_text = '[ข้อความถูกลบโดยเจ้าหน้าที่]') AS deleted,
         m.sent_at AS sentAt, m.read_at AS readAt, e.name AS employeeName
  FROM ChatMessage m LEFT JOIN Employee e ON e.employee_id = m.sender_employee_id
`;

function record(row) {
  return {
    ...row, id: Number(row.id), customerId: Number(row.customerId), deleted: Boolean(row.deleted),
    senderEmployeeId: row.senderEmployeeId == null ? null : Number(row.senderEmployeeId)
  };
}
