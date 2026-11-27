/**
 * โครงสร้างไฟล์: api/modules/employees/repository.js
 * หน้าที่: ติดต่อฐานข้อมูลของโมดูล บัญชีและสิทธิ์พนักงาน
 * ลำดับการทำงาน: รับคำสั่งจาก service → ทำ SQL/transaction → คืนข้อมูลจากฐานข้อมูล
 */

// ╔════════════════════════════════════════════════════════════════════╗
// ║           คำอธิบายโมดูล Employees Repository (ภาษาไทย)              ║
// ╚════════════════════════════════════════════════════════════════════╝
//
// ── ภาพรวม ──────────────────────────────────────────────────────────
// โมดูลนี้จัดการ "พนักงาน" (Employee) — ดูรายชื่อ, สร้างใหม่, แก้ไข
// มีระบบ Role Enforcement ป้องกันไม่ให้สร้าง/แก้ไขพนักงานที่มี role สูงกว่า
//
// ── ตารางที่เกี่ยวข้อง ──────────────────────────────────────────────
// Employee — เก็บข้อมูลพนักงาน
//   - employee_id    : PK
//   - email          : อีเมล (UNIQUE — ห้ามซ้ำ)
//   - password_hash  : รหัสผ่านที่เข้ารหัสแล้ว
//   - first_name, last_name : ชื่อ-นามสกุล
//   - phone          : เบอร์โทร
//   - role           : บทบาท (SUPERADMIN, EXECUTIVE, RECEPTION, 
//                      ACCOUNTING, HOUSEKEEPING)
//   - is_active      : ใช้งานอยู่หรือไม่ (1/0)
//   - created_at, updated_at
//
// ── 6 บทบาท (Role) ในระบบ ───────────────────────────────────────────
// SUPERADMIN   — ผู้ดูแลระบบสูงสุด (จัดการทุกอย่าง)
// EXECUTIVE    — ผู้บริหาร (MANAGEMENT level)
// RECEPTION    — พนักงานต้อนรับ (check-in/out, จอง)
// ACCOUNTING   — พนักงานบัญชี (การเงิน, refund)
// HOUSEKEEPING — แม่บ้าน (ทำความสะอาด, รายงานความเสียหาย)
// CUSTOMER     — ลูกค้า (ไม่ใช่ Employee แต่เป็น role ในระบบ)
//
// ── Method: list(page, limit) ───────────────────────────────────────
// ดึงรายชื่อพนักงานทั้งหมด (ไม่ส่ง password_hash)
// SELECT พร้อม snake_case→camelCase mapping
// มี pagination (LIMIT/OFFSET) + COUNT total
//
// ── Method: create(data, principal) ─────────────────────────────────
// สร้างพนักงานใหม่
// ขั้นตอน (ใน transaction):
//   1. enforceRole: ตรวจสิทธิ์ผู้สร้าง
//      - SUPERADMIN จัดการ MANAGEMENT (EXECUTIVE) ไม่ได้
//        (หมายเหตุ: นี่คือ business rule — superadmin กับ executive 
//         แยกสายการจัดการกัน)
//      - MANAGEMENT (EXECUTIVE) สร้าง SUPERADMIN ไม่ได้
//   2. INSERT Employee (email, password_hash, name, phone, role)
//   3. จับ ER_DUP_ENTRY → ถ้า email ซ้ำ ส่ง error 'อีเมลนี้ถูกใช้แล้ว'
//   4. เขียน AuditLog
//   5. คืนข้อมูลพนักงานที่สร้าง
// Pattern: Enforce Role → Insert → Handle Duplicate → Audit
//
// ── Method: update(id, data, principal) ─────────────────────────────
// แก้ไขข้อมูลพนักงาน
// ขั้นตอน (ใน transaction):
//   1. Lock employee (FOR UPDATE)
//   2. enforceUpdateRole: ตรวจสิทธิ์ (เหมือน create + เพิ่มเติม)
//   3. ป้องกัน Self-Deactivation: ห้ามปิดบัญชีตัวเอง
//      (ถ้า id ตรงกับ principal.id และ is_active=false → 403)
//   4. สร้าง SET clause แบบ dynamic (เฉพาะ field ที่ส่งมา)
//   5. UPDATE Employee
//   6. จับ ER_DUP_ENTRY สำหรับ email ซ้ำ
//   7. เขียน AuditLog (เก็บ before/after data)
//   8. คืนข้อมูลพนักงานที่แก้ไขแล้ว
// Pattern: Lock → Enforce Role → Validate → Dynamic Update → Audit
//
// ── Helper Functions ────────────────────────────────────────────────
// enforceRole(role, principal): ตรวจว่า principal มีสิทธิ์จัดการ role นั้น
// enforceUpdateRole(target, principal): enforceRole + ตรวจ role เดิมด้วย
// record(row): แปลง DB row → API response object
// SELECT constant: mapping snake_case → camelCase (ไม่เอา password_hash)
//
// ── Pattern ที่ใช้ ──────────────────────────────────────────────────
// - Role Enforcement: ตรวจลำดับชั้น role ก่อนอนุญาต
// - Self-Deactivation Prevention: ห้ามปิดบัญชีตัวเอง
// - ER_DUP_ENTRY handling: จับ MySQL duplicate error แปลงเป็น API error
// - Dynamic SET clause: สร้าง SQL SET เฉพาะ field ที่ส่งมา
// - FOR UPDATE locking: ล็อค row ก่อนแก้ไข
//
// ── FR/BR ที่เกี่ยวข้อง ─────────────────────────────────────────────
// FR: จัดการพนักงาน (ดู, เพิ่ม, แก้ไข, ปิดบัญชี)
// BR: ห้ามสร้าง/แก้ไขพนักงานที่มี role สูงกว่าหรือคนละสาย
// BR: ห้ามปิดบัญชีตัวเอง
// BR: email ต้องไม่ซ้ำ
// Entity: Employee
// Table: Employee, AuditLog
//

// SQL สำหรับ Employee; การสร้าง/แก้พนักงานเขียน AuditLog ใน transaction เดียวกัน
import{ApiError}from"../../middleware/errors.js";import{writeAudit}from"../auth/repository.js";
export class EmployeesRepository{constructor(pool){this.pool=pool;}async list({page,limit}){const [[count]]=await this.pool.execute("SELECT COUNT(*) AS total FROM Employee");const [rows]=await this.pool.execute(`${SELECT} ORDER BY employee_id LIMIT ? OFFSET ?`,[limit,(page-1)*limit]);return{data:rows.map(record),meta:{page,limit,total:Number(count.total)}};}async create(input,actor){enforceRole(actor.role,input.role);return this.#tx(async c=>{const[result]=await c.execute("INSERT INTO Employee (department_name,role_name,name,email,password_hash,active) VALUES (?,?,?,?,?,?)",[input.department,input.role,input.name,input.email,input.passwordHash,input.active]);const after=record((await c.execute(`${SELECT} WHERE employee_id=?`,[result.insertId]))[0][0]);await writeAudit(c,{entityType:"Employee",entityId:after.id,action:"EMPLOYEE_CREATED",actor:{type:"employee",id:actor.id},after});return after;});}async update(id,input,actor){return this.#tx(async c=>{const[rows]=await c.execute(`${SELECT} WHERE employee_id=? FOR UPDATE`,[id]);if(!rows[0])throw new ApiError(404,"EMPLOYEE_NOT_FOUND","Employee was not found");const before=record(rows[0]);enforceUpdateRole(actor.role,before.role,input.role);if(id===actor.id&&!input.active)throw new ApiError(409,"EMPLOYEE_SELF_DEACTIVATION","You cannot deactivate your own account");await c.execute("UPDATE Employee SET department_name=?,role_name=?,name=?,email=?,active=? WHERE employee_id=?",[input.department,input.role,input.name,input.email,input.active,id]);const after=record((await c.execute(`${SELECT} WHERE employee_id=?`,[id]))[0][0]);await writeAudit(c,{entityType:"Employee",entityId:id,action:"EMPLOYEE_UPDATED",actor:{type:"employee",id:actor.id},before,after});return after;});}async #tx(work){const c=await this.pool.getConnection();try{await c.beginTransaction();const r=await work(c);await c.commit();return r;}catch(e){await c.rollback();if(e?.code==="ER_DUP_ENTRY")throw new ApiError(409,"EMPLOYEE_EMAIL_IN_USE","Employee email is already in use");throw e;}finally{c.release();}}}
const SELECT=`SELECT employee_id AS id,department_name AS department,LOWER(role_name) AS role,name,email,active FROM Employee`;function record(row){return{...row,id:Number(row.id),active:Boolean(row.active)};}function enforceRole(actorRole,targetRole){if(actorRole!=="superadmin"&&targetRole==="SUPERADMIN")throw new ApiError(403,"EMPLOYEE_ROLE_FORBIDDEN","Management cannot create Superadmin accounts");if(actorRole==="superadmin"&&targetRole==="MANAGEMENT")throw new ApiError(403,"EMPLOYEE_ROLE_FORBIDDEN","Superadmin cannot manage Management accounts");}function enforceUpdateRole(actorRole,beforeRole,targetRole){if(actorRole==="superadmin"&&(beforeRole==="management"||targetRole==="MANAGEMENT"))throw new ApiError(403,"EMPLOYEE_ROLE_FORBIDDEN","Superadmin cannot manage Management accounts");if(actorRole!=="superadmin"&&(beforeRole==="superadmin"||targetRole==="SUPERADMIN"))throw new ApiError(403,"EMPLOYEE_ROLE_FORBIDDEN","Management cannot manage Superadmin accounts");}
