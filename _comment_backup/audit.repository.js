/**
 * โครงสร้างไฟล์: api/modules/audit/repository.js
 * หน้าที่: ติดต่อฐานข้อมูลของโมดูล ประวัติการทำงาน (Audit)
 * ลำดับการทำงาน: รับคำสั่งจาก service → ทำ SQL/transaction → คืนข้อมูลจากฐานข้อมูล
 */

// SQL สำหรับอ่าน AuditLog; ฟังก์ชันเขียน audit กลางอยู่ที่ api/modules/auth/repository.js:writeAudit

// ╔════════════════════════════════════════════════════════════════════╗
// ║               คำอธิบายโมดูล Audit Repository (ภาษาไทย)              ║
// ╚════════════════════════════════════════════════════════════════════╝
//
// ── ภาพรวม ──────────────────────────────────────────────────────────
// โมดูลนี้ทำหน้าที่ "อ่าน" ประวัติการกระทำ (AuditLog) จากฐานข้อมูล
// ทุก action ที่เกิดขึ้นในระบบ (สร้าง, แก้ไข, ลบ ฯลฯ) จะถูกบันทึก
// ลงตาราง AuditLog โดยฟังก์ชัน writeAudit() ที่อยู่ใน auth/repository.js
// โมดูลนี้มีแค่ method เดียวคือ list() ไว้ดึงประวัติมาแสดง
//
// ── ตารางที่เกี่ยวข้อง ──────────────────────────────────────────────
// AuditLog — บันทึกทุกการกระทำในระบบ
//   - audit_log_id  : PK (BigInt → แปลงเป็น Number ก่อนส่งคืน)
//   - entity_type   : ชนิดข้อมูลที่ถูกกระทำ เช่น 'Booking', 'Payment', 'Room'
//   - entity_id     : ID ของ record ที่ถูกกระทำ
//   - action        : ชนิดการกระทำ เช่น 'CREATE', 'UPDATE', 'STATUS_CHANGE'
//   - actor_type    : ผู้กระทำเป็น 'CUSTOMER' หรือ 'EMPLOYEE'
//   - actor_customer_id / actor_employee_id : ID ของผู้กระทำ
//   - before_data   : ข้อมูล JSON ก่อนเปลี่ยน (snapshot)
//   - after_data    : ข้อมูล JSON หลังเปลี่ยน (snapshot)
//   - reason        : เหตุผลประกอบ (ถ้ามี)
//   - created_at    : เวลาที่เกิดเหตุการณ์
//
// ── Method: list({ page, limit, entityType, action, employeeId }) ───
// รับ parameter สำหรับกรองข้อมูล:
//   - page       : หน้าที่ต้องการ (pagination)
//   - limit      : จำนวน record ต่อหน้า
//   - entityType : (optional) กรองตามชนิด entity เช่น 'Booking'
//   - action     : (optional) กรองตามชนิด action เช่น 'CREATE'
//   - employeeId : (optional) กรองตามพนักงานที่ทำ
//
// วิธีทำงาน:
//   1. สร้าง WHERE clause แบบ dynamic จาก parameter ที่ส่งมา
//   2. Query COUNT(*) เพื่อนับจำนวนทั้งหมด (สำหรับ pagination meta)
//   3. Query SELECT ข้อมูลจริง + ORDER BY DESC (ใหม่สุดก่อน) + LIMIT/OFFSET
//   4. แปลง BigInt ID เป็น Number (เพราะ MySQL2 คืน BigInt)
//   5. คืน { data: [...rows], meta: { page, limit, total } }
//
// ── Pattern ที่ใช้ ──────────────────────────────────────────────────
// - Dynamic WHERE: สร้าง clause เฉพาะ parameter ที่มีค่า
// - Pagination: LIMIT + OFFSET คำนวณจาก page × limit
// - BigInt→Number mapping: MySQL2 driver คืน BigInt สำหรับ BIGINT column
//   ต้องแปลงเป็น Number ก่อนส่ง JSON (JSON ไม่รองรับ BigInt)
//
// ── FR/BR ที่เกี่ยวข้อง ─────────────────────────────────────────────
// FR: ดูประวัติการกระทำในระบบ (Audit Trail)
// BR: ทุกการเปลี่ยนแปลงข้อมูลต้องถูกบันทึกไว้ตรวจสอบได้
// Entity: AuditLog
// Table: AuditLog → columns: audit_log_id, entity_type, entity_id,
//        action, actor_type, actor_customer_id, actor_employee_id,
//        before_data, after_data, reason, created_at
//
export class AuditRepository{constructor(pool){this.pool=pool;}async list({page,limit,entityType,action,employeeId}){const clauses=[],values=[];if(entityType){clauses.push("entity_type=?");values.push(entityType);}if(action){clauses.push("action=?");values.push(action);}if(employeeId){clauses.push("actor_employee_id=?");values.push(employeeId);}const where=clauses.length?`WHERE ${clauses.join(" AND ")}`:"";const[[count]]=await this.pool.execute(`SELECT COUNT(*) AS total FROM AuditLog ${where}`,values);const[rows]=await this.pool.execute(`SELECT audit_log_id AS id,entity_type AS entityType,entity_id AS entityId,action,actor_type AS actorType,actor_customer_id AS actorCustomerId,actor_employee_id AS actorEmployeeId,before_data AS beforeData,after_data AS afterData,reason,created_at AS createdAt FROM AuditLog ${where} ORDER BY audit_log_id DESC LIMIT ? OFFSET ?`,[...values,limit,(page-1)*limit]);return{data:rows.map(row=>({...row,id:Number(row.id),entityId:Number(row.entityId),actorCustomerId:row.actorCustomerId==null?null:Number(row.actorCustomerId),actorEmployeeId:row.actorEmployeeId==null?null:Number(row.actorEmployeeId)})),meta:{page,limit,total:Number(count.total)}};}}
