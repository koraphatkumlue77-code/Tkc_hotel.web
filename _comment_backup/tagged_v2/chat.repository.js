import { ApiError } from "../../middleware/errors.js";  // นำเข้าคลาส error ที่มีรหัส HTTP
import { writeAudit } from "../auth/repository.js";  // นำเข้าฟังก์ชันบันทึก AuditLog

export class ChatRepository {  // คลาสจัดการแชทระหว่างลูกค้ากับพนักงาน (ตาราง ChatMessage)
  constructor(pool) { this.pool = pool; }  // รับ connection pool ของ MySQL แล้วเก็บไว้

  async messages(customerId, { after, limit }, reader) {  // ดึงข้อความแชทของลูกค้า 1 คน (reader = ใครเป็นคนเปิดอ่าน)
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction
      const [customer] = await connection.execute(  // ตรวจว่าลูกค้ามีอยู่จริงและยังใช้งานอยู่
        "/* [REQ-11 / BR-74] */ SELECT customer_id AS id FROM Customer WHERE customer_id = ? AND active = TRUE FOR UPDATE",  // SQL: หาลูกค้าที่ active และล็อกแถวไว้
        [customerId]  // ค่าที่แทน ? คือรหัสลูกค้า
      );  // จบ query
      if (!customer[0]) throw new ApiError(404, "CUSTOMER_NOT_FOUND", "Customer was not found");  // ไม่พบลูกค้า → ตอบ 404
      await connection.execute(  // ทำเครื่องหมายว่าข้อความของอีกฝ่ายถูกอ่านแล้ว
        "/* [REQ-11 / BR-74] */ UPDATE ChatMessage SET read_at = CURRENT_TIMESTAMP WHERE customer_id = ? AND read_at IS NULL AND sender_type = ?",  // SQL: ตั้งเวลา read_at ให้ข้อความที่ยังไม่ได้อ่านของอีกฝ่าย
        [customerId, reader === "EMPLOYEE" ? "CUSTOMER" : "EMPLOYEE"]  // ถ้าพนักงานอ่าน → อัปเดตข้อความของลูกค้า ถ้าลูกค้าอ่าน → อัปเดตข้อความของพนักงาน
      );  // จบ query
      const [rows] = await connection.execute(  // ดึงรายการข้อความ
        `/* [REQ-11 / BR-74] */${MESSAGE_SELECT} WHERE m.customer_id = ? AND m.message_id > ? ORDER BY m.message_id LIMIT ?`,  // SQL: ข้อความของลูกค้าคนนี้ที่ใหม่กว่า after เรียงตามลำดับ จำกัดจำนวน
        [customerId, after, limit]  // ค่าที่แทน ?: รหัสลูกค้า, รหัสข้อความล่าสุดที่มีแล้ว, จำนวนสูงสุด
      );  // จบ query
      await connection.commit();  // ยืนยัน transaction
      return rows.map(record);  // แปลงแต่ละแถวด้วย record() แล้วส่งกลับ
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิกทุกอย่างใน transaction
      throw error;  // ส่ง error ต่อออกไป
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection ให้ pool
    }
  }  // จบ method messages

  async send(customerId, senderType, employeeId, input, principal) {  // ส่งข้อความใหม่ (senderType = CUSTOMER หรือ EMPLOYEE)
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction
      const [customer] = await connection.execute(  // ตรวจว่าลูกค้าปลายทางมีอยู่จริง
        "/* [REQ-11 / BR-74] */ SELECT customer_id AS id FROM Customer WHERE customer_id = ? AND active = TRUE FOR UPDATE",  // SQL: หาลูกค้าที่ active และล็อกแถว
        [customerId]  // ค่าที่แทน ? คือรหัสลูกค้า
      );  // จบ query
      if (!customer[0]) throw new ApiError(404, "CUSTOMER_NOT_FOUND", "Customer was not found");  // ไม่พบลูกค้า → 404
      const [result] = await connection.execute(  // บันทึกข้อความใหม่
        "/* [REQ-11 / BR-74] */ INSERT INTO ChatMessage (customer_id, sender_type, sender_employee_id, message_text) VALUES (?, ?, ?, ?)",  // SQL: เพิ่มแถวใน ChatMessage (ลูกค้า, ผู้ส่ง, พนักงานที่ส่ง, ข้อความ)
        [customerId, senderType, employeeId, input.message]  // ค่าที่จะบันทึก
      );  // จบ query
      const response = {  // สร้าง object ข้อความที่ส่งกลับ
        id: Number(result.insertId), customerId, senderType, message: input.message,  // รหัสข้อความใหม่ ลูกค้า ผู้ส่ง และเนื้อความ
        sentAt: new Date(), readAt: null  // เวลาที่ส่ง และยังไม่มีใครอ่าน
      };  // จบ object
      await writeAudit(connection, {  // บันทึกประวัติการส่งข้อความ
        entityType: "ChatMessage", entityId: response.id, action: "CHAT_MESSAGE_SENT",  // ประเภทข้อมูล รหัส และชื่อการกระทำ
        actor: { type: principal.type, id: principal.id },  // ผู้ที่ส่ง (ลูกค้าหรือพนักงาน)
        after: { id: response.id, customerId, senderType }  // ข้อมูลที่บันทึก (ไม่เก็บเนื้อความ)
      });  // จบ writeAudit
      await connection.commit();  // ยืนยัน transaction
      return response;  // ส่งข้อความที่สร้างกลับ
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      throw error;  // ส่ง error ต่อ
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection
    }
  }  // จบ method send

  async deleteMessage(customerId, messageId, principal) {  // พนักงานลบข้อความ (แทนที่ข้อความ ไม่ลบแถวจริง)
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction
      const [rows] = await connection.execute(  // หาข้อความที่จะลบ
        "/* [REQ-11 / BR-74] */ SELECT message_id AS id, sender_type AS senderType FROM ChatMessage WHERE message_id = ? AND customer_id = ? FOR UPDATE",  // SQL: ข้อความตามรหัส ที่เป็นของลูกค้าคนนี้ และล็อกแถว
        [messageId, customerId]  // ค่าที่แทน ?: รหัสข้อความ, รหัสลูกค้า
      );  // จบ query
      const message = rows[0];  // เอาแถวแรกที่เจอ
      if (!message) throw new ApiError(404, "CHAT_MESSAGE_NOT_FOUND", "Chat message was not found");  // ไม่พบข้อความ → 404
      await connection.execute(  // แทนที่เนื้อความด้วยข้อความแจ้งว่าถูกลบ
        "/* [REQ-11 / BR-74, BR-22] */ UPDATE ChatMessage SET message_text = '[ข้อความถูกลบโดยเจ้าหน้าที่]' WHERE message_id = ? AND customer_id = ?",  // SQL: UPDATE ข้อความเป็น [ข้อความถูกลบโดยเจ้าหน้าที่]
        [messageId, customerId]  // ค่าที่แทน ?
      );  // จบ query
      await writeAudit(connection, {  // บันทึกประวัติการลบ
        entityType: "ChatMessage", entityId: messageId, action: "CHAT_MESSAGE_DELETED",  // ประเภทข้อมูล รหัส และชื่อการกระทำ
        actor: { type: principal.type, id: principal.id },  // พนักงานที่ลบ
        before: { customerId, senderType: message.senderType },  // ข้อมูลก่อนลบ
        after: { deleted: true }  // ข้อมูลหลังลบ
      });  // จบ writeAudit
      await connection.commit();  // ยืนยัน transaction
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      throw error;  // ส่ง error ต่อ
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection
    }
  }  // จบ method deleteMessage

  async conversations({ page, limit }) {  // รายการห้องแชท (1 ห้องต่อ 1 ลูกค้า) สำหรับพนักงาน แบบแบ่งหน้า
    const [[count]] = await this.pool.execute(  // นับจำนวนลูกค้าที่มีแชท
      "/* [REQ-11 / BR-74] */ SELECT COUNT(DISTINCT customer_id) AS total FROM ChatMessage"  // SQL: นับ customer_id แบบไม่ซ้ำ
    );  // จบ query
    const [rows] = await this.pool.execute(`/* [REQ-11 / BR-74] */  -- ดึงข้อมูลสรุปของแต่ละห้องแชท
      SELECT c.customer_id AS customerId, c.full_name AS customerName, c.email,  -- รหัส ชื่อ และอีเมลลูกค้า
             MAX(m.sent_at) AS lastMessageAt,  -- เวลาของข้อความล่าสุด
             SUM(m.sender_type = 'CUSTOMER' AND m.read_at IS NULL) AS unreadCount,  -- จำนวนข้อความจากลูกค้าที่พนักงานยังไม่อ่าน
             (SELECT x.message_text FROM ChatMessage x WHERE x.customer_id = c.customer_id  -- subquery: เอาข้อความล่าสุดของลูกค้าคนนี้
              ORDER BY x.message_id DESC LIMIT 1) AS lastMessage  -- เรียงจากใหม่สุดเอา 1 ข้อความ
      FROM ChatMessage m JOIN Customer c ON c.customer_id = m.customer_id  -- จาก ChatMessage เชื่อมกับ Customer
      GROUP BY c.customer_id, c.full_name, c.email  -- จัดกลุ่มตามลูกค้า
      ORDER BY lastMessageAt DESC LIMIT ? OFFSET ?  -- เรียงแชทที่มีข้อความล่าสุดก่อน และแบ่งหน้า
    `, [limit, (page - 1) * limit]);  // จบ query ส่ง limit และ offset
    return {  // ส่งผลลัพธ์กลับ
      data: rows.map(row => ({ ...row, customerId: Number(row.customerId), unreadCount: Number(row.unreadCount) })),  // แปลงรหัสลูกค้าและจำนวนยังไม่อ่านเป็น number
      meta: { page, limit, total: Number(count.total) }  // ข้อมูลการแบ่งหน้า
    };  // จบ object
  }  // จบ method conversations
}  // จบคลาส ChatRepository

const MESSAGE_SELECT = `  -- SQL ที่ใช้ซ้ำสำหรับดึงข้อความ
  SELECT m.message_id AS id, m.customer_id AS customerId, m.sender_type AS senderType,  -- รหัสข้อความ ลูกค้า และผู้ส่ง
         m.sender_employee_id AS senderEmployeeId, m.message_text AS message,  -- พนักงานที่ส่ง และเนื้อความ
         (m.message_text = '[ข้อความถูกลบโดยเจ้าหน้าที่]') AS deleted,  -- ถ้าเนื้อความเป็นข้อความถูกลบ ให้ deleted = 1
         m.sent_at AS sentAt, m.read_at AS readAt, e.name AS employeeName  -- เวลาส่ง เวลาอ่าน และชื่อพนักงาน
  FROM ChatMessage m LEFT JOIN Employee e ON e.employee_id = m.sender_employee_id  -- LEFT JOIN Employee เพราะข้อความจากลูกค้าไม่มีพนักงาน
`;  // จบ SQL

function record(row) {  // แปลงแถวข้อความให้อยู่ในรูปที่ใช้งานได้
  return {  // ส่ง object ใหม่กลับ
    ...row, id: Number(row.id), customerId: Number(row.customerId), deleted: Boolean(row.deleted),  // แปลงรหัสเป็น number และ deleted เป็น true/false
    senderEmployeeId: row.senderEmployeeId == null ? null : Number(row.senderEmployeeId)  // รหัสพนักงาน ถ้าไม่มีให้เป็น null
  };  // จบ object
}  // จบ record
