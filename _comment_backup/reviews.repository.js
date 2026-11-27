/**
 * โครงสร้างไฟล์: api/modules/reviews/repository.js
 * หน้าที่: ติดต่อฐานข้อมูลของโมดูล รีวิว
 * ลำดับการทำงาน: รับคำสั่งจาก service → ทำ SQL/transaction → คืนข้อมูลจากฐานข้อมูล
 */

// ╔════════════════════════════════════════════════════════════════════╗
// ║             คำอธิบายโมดูล Reviews Repository (ภาษาไทย)              ║
// ╚════════════════════════════════════════════════════════════════════╝
//
// ── ภาพรวม ──────────────────────────────────────────────────────────
// โมดูลนี้จัดการ "รีวิว" ของลูกค้า — ดูรีวิว, เขียนรีวิว, ซ่อนรีวิว
// ลูกค้าเขียนรีวิวได้เฉพาะ booking ที่ CHECKED_OUT แล้วเท่านั้น
// และเขียนได้ครั้งเดียวต่อ booking (ป้องกัน duplicate)
//
// ── ตารางที่เกี่ยวข้อง ──────────────────────────────────────────────
// Review        — เก็บรีวิว (rating, comment, hidden, hidden_reason)
// Booking       — ตรวจสอบสถานะ CHECKED_OUT ก่อนให้เขียนรีวิว
// BookingRoom   — ดึงข้อมูลห้องที่ลูกค้าพัก (JOIN เพื่อแสดงชื่อห้อง)
// Room          — ชื่อ/เลขห้อง
// RoomType      — ประเภทห้อง
// Customer      — ชื่อลูกค้าผู้เขียน
//
// ── Method: list(page, limit) ───────────────────────────────────────
// ดึงรีวิวทั้งหมดที่ยังไม่ถูกซ่อน (hidden=0) + ข้อมูลลูกค้า, ห้อง
// JOIN: Review → Booking → BookingRoom → Room → RoomType, Customer
// เรียงจากใหม่สุด, มี pagination (LIMIT/OFFSET)
// คืน: { data: [...reviews], meta: { page, limit, total } }
//
// ── Method: create(bookingId, { rating, comment }, principal) ───────
// ลูกค้าเขียนรีวิวใหม่
// ขั้นตอน (ใน transaction):
//   1. Lock booking (FOR UPDATE) → ตรวจว่าเป็นของลูกค้าคนนี้
//   2. ตรวจสถานะ booking = CHECKED_OUT (ต้อง checkout แล้วเท่านั้น)
//   3. ตรวจว่ายังไม่เคยเขียนรีวิว (SELECT existing review FOR UPDATE)
//   4. ถ้ามีรีวิวอยู่แล้ว → 409 Conflict
//   5. INSERT Review (rating 1-5, comment)
//   6. เขียน AuditLog
// Pattern: Lock → Validate State → Check Duplicate → Insert → Audit
// BR: เขียนรีวิวได้ 1 ครั้งต่อ booking, ต้อง CHECKED_OUT เท่านั้น
//
// ── Method: hide(reviewId, { reason }, principal) ───────────────────
// พนักงานซ่อนรีวิว (ไม่ลบจริง)
// ขั้นตอน (ใน transaction):
//   1. Lock review (FOR UPDATE)
//   2. ตรวจว่ารีวิวมีอยู่จริง → 404 ถ้าไม่เจอ
//   3. UPDATE hidden=1, hidden_reason=เหตุผล, hidden_by=พนักงาน
//   4. เขียน AuditLog
// Pattern: Lock → Validate → Soft Hide → Audit
// BR: รีวิวที่ซ่อนจะไม่แสดงใน list() แต่ยังอยู่ในระบบ
//
// ── Pattern ที่ใช้ ──────────────────────────────────────────────────
// - #tx (private transaction helper): เปิด transaction + auto commit/rollback
// - FOR UPDATE row locking: ล็อค row ก่อนแก้ไข ป้องกัน race condition
// - Duplicate prevention: ตรวจว่ามีรีวิวแล้วก่อน INSERT
// - Soft hide (ไม่ลบจริง): เก็บหลักฐานไว้ตรวจสอบ
//
// ── FR/BR ที่เกี่ยวข้อง ─────────────────────────────────────────────
// FR: ลูกค้าเขียนรีวิวหลัง checkout / พนักงานซ่อนรีวิวไม่เหมาะสม
// BR: เขียนรีวิวได้เฉพาะ CHECKED_OUT, 1 รีวิวต่อ 1 booking
// BR: ซ่อนรีวิวต้องมีเหตุผล + บันทึก AuditLog
// Entity: Review, Booking, Room, Customer
//

// SQL สำหรับ Review; ตรวจ Booking ก่อนรับรีวิว และเขียน AuditLog เมื่อซ่อนรีวิว
import { ApiError } from "../../middleware/errors.js"; import { writeAudit } from "../auth/repository.js";
export class ReviewsRepository { constructor(pool){this.pool=pool;} async list({page,limit}){const [[c]]=await this.pool.execute("SELECT COUNT(*) AS total FROM Review WHERE status='PUBLISHED'");const [rows]=await this.pool.execute(`SELECT rv.review_id AS id,rv.rating,rv.content,rv.created_at AS createdAt,c.full_name AS customerName,(SELECT rt.type_name FROM BookingRoom br JOIN RoomType rt ON rt.room_type_id=br.room_type_id WHERE br.booking_id=b.booking_id ORDER BY br.booking_room_id LIMIT 1) AS roomTypeName FROM Review rv JOIN Booking b ON b.booking_id=rv.booking_id JOIN Customer c ON c.customer_id=b.customer_id WHERE rv.status='PUBLISHED' ORDER BY rv.created_at DESC LIMIT ? OFFSET ?`,[limit,(page-1)*limit]);return{data:rows,meta:{page,limit,total:Number(c.total)}};} async create(bookingId,customerId,input){return this.#tx(async c=>{const [b]=await c.execute("SELECT booking_id AS id,status FROM Booking WHERE booking_id=? AND customer_id=? FOR UPDATE",[bookingId,customerId]);if(!b[0])throw new ApiError(404,"BOOKING_NOT_FOUND","Booking was not found");if(b[0].status!=="CHECKED_OUT")throw new ApiError(409,"REVIEW_NOT_ELIGIBLE","Only a completed stay can be reviewed");const [exists]=await c.execute("SELECT review_id FROM Review WHERE booking_id=? FOR UPDATE",[bookingId]);if(exists[0])throw new ApiError(409,"REVIEW_ALREADY_EXISTS","Booking already has a review");const [result]=await c.execute("INSERT INTO Review (booking_id,rating,content,status) VALUES (?,?,?,'PUBLISHED')",[bookingId,input.rating,input.content]);const response={id:Number(result.insertId),bookingId,rating:input.rating,content:input.content,status:"PUBLISHED"};await writeAudit(c,{entityType:"Review",entityId:response.id,action:"REVIEW_CREATED",actor:{type:"customer",id:customerId},after:response});return response;});} async hide(id,input,employeeId){return this.#tx(async c=>{const [rows]=await c.execute("SELECT review_id AS id,status FROM Review WHERE review_id=? FOR UPDATE",[id]);if(!rows[0])throw new ApiError(404,"REVIEW_NOT_FOUND","Review was not found");if(rows[0].status==="HIDDEN")return{id,status:"HIDDEN"};await c.execute("UPDATE Review SET status='HIDDEN',hidden_by=?,hidden_at=CURRENT_TIMESTAMP,hidden_reason=? WHERE review_id=?",[employeeId,input.reason,id]);const after={id,status:"HIDDEN",reason:input.reason};await writeAudit(c,{entityType:"Review",entityId:id,action:"REVIEW_HIDDEN",actor:{type:"employee",id:employeeId},before:rows[0],after,reason:input.reason});return after;});} async #tx(work){const c=await this.pool.getConnection();try{await c.beginTransaction();const r=await work(c);await c.commit();return r;}catch(e){await c.rollback();throw e;}finally{c.release();}}}
