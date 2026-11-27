import { ApiError } from "../../middleware/errors.js";  // นำเข้าคลาส error ที่มีรหัส HTTP
import { writeAudit } from "../auth/repository.js";  // นำเข้าฟังก์ชันบันทึก AuditLog

export class ReviewsRepository {  // คลาสจัดการรีวิว (ตาราง Review)
  constructor(pool) {  // รับ connection pool ของ MySQL
    this.pool = pool;  // เก็บ pool ไว้ใช้ยิง query
  }  // จบ constructor
  async list({ page, limit }) {  // ดึงรีวิวที่เผยแพร่อยู่ แบบแบ่งหน้า
    const [[c]] = await this.pool.execute("/* [REQ-11 / BR-70, BR-72] */ SELECT COUNT(*) AS total FROM Review WHERE status='PUBLISHED'");  // นับจำนวนรีวิวที่สถานะ PUBLISHED (ไม่นับที่ถูกซ่อน)
    const [rows] = await this.pool.execute(`/* [REQ-11 / BR-70, BR-72] */SELECT rv.review_id AS id,rv.rating,rv.content,rv.created_at AS createdAt,c.full_name AS customerName,(SELECT rt.type_name FROM BookingRoom br JOIN RoomType rt ON rt.room_type_id=br.room_type_id WHERE br.booking_id=b.booking_id ORDER BY br.booking_room_id LIMIT 1) AS roomTypeName FROM Review rv JOIN Booking b ON b.booking_id=rv.booking_id JOIN Customer c ON c.customer_id=b.customer_id WHERE rv.status='PUBLISHED' ORDER BY rv.created_at DESC LIMIT ? OFFSET ?`, [limit, (page - 1) * limit]);  // ดึงรีวิว + ชื่อลูกค้า (JOIN Booking→Customer) + ชื่อประเภทห้องแรกของการจอง (subquery BookingRoom→RoomType) เรียงใหม่สุดก่อน
    return { data: rows, meta: { page, limit, total: Number(c.total) } };  // ส่งรายการรีวิวพร้อมข้อมูลการแบ่งหน้า
  }  // จบ method list
  async create(bookingId, customerId, input) {  // ลูกค้าเขียนรีวิวให้การจองของตัวเอง
    return this.#tx(async c => {  // ทำงานใน transaction
      const [b] = await c.execute("/* [REQ-11 / BR-70, BR-71] */ SELECT booking_id AS id,status FROM Booking WHERE booking_id=? AND customer_id=? FOR UPDATE", [bookingId, customerId]);  // หา booking ที่เป็นของลูกค้าคนนี้และล็อกแถวไว้
      if (!b[0]) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");  // ไม่พบ booking หรือไม่ใช่ของลูกค้าคนนี้ → 404
      if (b[0].status !== "CHECKED_OUT") throw new ApiError(409, "REVIEW_NOT_ELIGIBLE", "Only a completed stay can be reviewed");  // รีวิวได้เฉพาะ booking ที่เช็คเอาต์แล้ว
      const [exists] = await c.execute("/* [REQ-11 / BR-70, BR-71] */ SELECT review_id FROM Review WHERE booking_id=? FOR UPDATE", [bookingId]);  // ตรวจว่า booking นี้มีรีวิวอยู่แล้วหรือยัง
      if (exists[0]) throw new ApiError(409, "REVIEW_ALREADY_EXISTS", "Booking already has a review");  // 1 booking รีวิวได้ครั้งเดียว ถ้ามีแล้วตอบ 409
      const [result] = await c.execute("/* [REQ-11 / BR-70] */ INSERT INTO Review (booking_id,rating,content,status) VALUES (?,?,?,'PUBLISHED')", [bookingId, input.rating, input.content]);  // เพิ่มรีวิวใหม่ (คะแนน + ข้อความ) สถานะเผยแพร่ทันที
      const response = { id: Number(result.insertId), bookingId, rating: input.rating, content: input.content, status: "PUBLISHED" };  // สร้าง object ผลลัพธ์จากรหัสที่ได้จาก INSERT
      await writeAudit(c, { entityType: "Review", entityId: response.id, action: "REVIEW_CREATED", actor: { type: "customer", id: customerId }, after: response });  // บันทึกประวัติว่าลูกค้าสร้างรีวิว
      return response;  // ส่งรีวิวที่สร้างกลับ
    });  // จบ transaction
  }  // จบ method create
  async hide(id, input, employeeId) {  // พนักงานซ่อนรีวิว (ไม่ลบจริง)
    return this.#tx(async c => {  // ทำงานใน transaction
      const [rows] = await c.execute("/* [REQ-11 / BR-72] */ SELECT review_id AS id,status FROM Review WHERE review_id=? FOR UPDATE", [id]);  // อ่านรีวิวและล็อกแถวไว้
      if (!rows[0]) throw new ApiError(404, "REVIEW_NOT_FOUND", "Review was not found");  // ไม่พบรีวิว → 404
      if (rows[0].status === "HIDDEN") return { id, status: "HIDDEN" };  // ถ้าซ่อนอยู่แล้วไม่ต้องทำซ้ำ ตอบกลับเลย
      await c.execute("/* [REQ-11 / BR-72] */ UPDATE Review SET status='HIDDEN',hidden_by=?,hidden_at=CURRENT_TIMESTAMP,hidden_reason=? WHERE review_id=?", [employeeId, input.reason, id]);  // เปลี่ยนสถานะเป็น HIDDEN พร้อมบันทึกผู้ซ่อน เวลา และเหตุผล
      const after = { id, status: "HIDDEN", reason: input.reason };  // ข้อมูลหลังซ่อน
      await writeAudit(c, { entityType: "Review", entityId: id, action: "REVIEW_HIDDEN", actor: { type: "employee", id: employeeId }, before: rows[0], after, reason: input.reason });  // บันทึกประวัติการซ่อนรีวิวพร้อมเหตุผล
      return after;  // ส่งผลลัพธ์กลับ
    });  // จบ transaction
  }  // จบ method hide
  async #tx(work) {  // ตัวช่วยเปิด transaction (private)
    const c = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await c.beginTransaction();  // เริ่ม transaction
      const r = await work(c);  // รันงานที่ส่งเข้ามา
      await c.commit();  // สำเร็จ → ยืนยันข้อมูลลงฐานข้อมูล
      return r;  // ส่งผลลัพธ์กลับ
    } catch (e) {  // ถ้าเกิด error
      await c.rollback();  // ยกเลิกทุกอย่างใน transaction
      throw e;  // ส่ง error ต่อออกไป
    } finally {  // ทำเสมอ
      c.release();  // คืน connection ให้ pool
    }  // จบ try/catch/finally
  }  // จบ #tx
}  // จบคลาส ReviewsRepository
