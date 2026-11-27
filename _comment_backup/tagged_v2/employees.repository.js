import { ApiError } from "../../middleware/errors.js";  // นำเข้าคลาส error ที่มีรหัส HTTP (403, 404, 409)
import { writeAudit } from "../auth/repository.js";  // นำเข้าฟังก์ชันบันทึกประวัติลงตาราง AuditLog

export class EmployeesRepository {  // คลาสจัดการข้อมูลพนักงาน (ตาราง Employee)
  constructor(pool) {  // รับ connection pool ของ MySQL
    this.pool = pool;  // เก็บ pool ไว้ใช้ยิง query
  }  // จบ constructor
  async list({ page, limit }) {  // ดึงรายชื่อพนักงานแบบแบ่งหน้า
    const [[count]] = await this.pool.execute("/* [REQ-12 / BR-21] */ SELECT COUNT(*) AS total FROM Employee");  // นับจำนวนพนักงานทั้งหมด
    const [rows] = await this.pool.execute(`/* [REQ-12 / BR-21] */${SELECT} ORDER BY employee_id LIMIT ? OFFSET ?`, [limit, (page - 1) * limit]);  // ดึงพนักงานเฉพาะหน้าที่ขอ เรียงตามรหัส
    return { data: rows.map(record), meta: { page, limit, total: Number(count.total) } };  // แปลงแต่ละแถวด้วย record() แล้วส่งกลับพร้อมข้อมูลการแบ่งหน้า
  }  // จบ method list
  async create(input, actor) {  // สร้างบัญชีพนักงานใหม่ (actor = คนที่กำลังสร้าง)
    enforceRole(actor.role, input.role);  // ตรวจสิทธิ์ว่าผู้สร้างมีสิทธิ์สร้างพนักงานตำแหน่งนี้หรือไม่
    return this.#tx(async c => {  // ทำงานใน transaction (ผิดพลาดจะ rollback ทั้งหมด)
      const [result] = await c.execute("/* [REQ-12 / BR-19, BR-20, BR-21] */ INSERT INTO Employee (department_name,role_name,name,email,password_hash,active) VALUES (?,?,?,?,?,?)", [input.department, input.role, input.name, input.email, input.passwordHash, input.active]);  // เพิ่มแถวพนักงานใหม่ (รหัสผ่านถูก hash มาแล้ว)
      const after = record((await c.execute(`/* [REQ-12 / BR-20] */${SELECT} WHERE employee_id=?`, [result.insertId]))[0][0]);  // อ่านข้อมูลพนักงานที่เพิ่งสร้างกลับมา แล้วแปลงรูปแบบ
      await writeAudit(c, { entityType: "Employee", entityId: after.id, action: "EMPLOYEE_CREATED", actor: { type: "employee", id: actor.id }, after });  // บันทึกประวัติว่าใครสร้างพนักงานคนนี้
      return after;  // ส่งข้อมูลพนักงานใหม่กลับ
    });  // จบ transaction
  }  // จบ method create
  async update(id, input, actor) {  // แก้ไขข้อมูลพนักงานตามรหัส id
    return this.#tx(async c => {  // ทำงานใน transaction
      const [rows] = await c.execute(`/* [REQ-12 / BR-20] */${SELECT} WHERE employee_id=? FOR UPDATE`, [id]);  // อ่านข้อมูลเดิมและล็อกแถวไว้ (FOR UPDATE) กันคนอื่นแก้พร้อมกัน
      if (!rows[0]) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee was not found");  // ถ้าไม่พบพนักงาน ตอบ 404
      const before = record(rows[0]);  // เก็บข้อมูลก่อนแก้ไว้บันทึกใน Audit
      enforceUpdateRole(actor.role, before.role, input.role);  // ตรวจสิทธิ์ว่าแก้พนักงานตำแหน่งนี้ได้หรือไม่
      if (id === actor.id && !input.active) throw new ApiError(409, "EMPLOYEE_SELF_DEACTIVATION", "You cannot deactivate your own account");  // ห้ามปิดใช้งานบัญชีของตัวเอง
      await c.execute("/* [REQ-12 / BR-19, BR-20, BR-21] */ UPDATE Employee SET department_name=?,role_name=?,name=?,email=?,active=? WHERE employee_id=?", [input.department, input.role, input.name, input.email, input.active, id]);  // อัปเดตแผนก ตำแหน่ง ชื่อ อีเมล และสถานะใช้งาน
      const after = record((await c.execute(`/* [REQ-12 / BR-20] */${SELECT} WHERE employee_id=?`, [id]))[0][0]);  // อ่านข้อมูลหลังแก้กลับมา
      await writeAudit(c, { entityType: "Employee", entityId: id, action: "EMPLOYEE_UPDATED", actor: { type: "employee", id: actor.id }, before, after });  // บันทึกประวัติก่อน/หลังแก้ไข
      return after;  // ส่งข้อมูลหลังแก้กลับ
    });  // จบ transaction
  }  // จบ method update
  async #tx(work) {  // ตัวช่วยเปิด transaction (private ใช้ภายในคลาส)
    const c = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await c.beginTransaction();  // เริ่ม transaction
      const r = await work(c);  // รันงานที่ส่งเข้ามา
      await c.commit();  // สำเร็จ → ยืนยันการเปลี่ยนแปลงลงฐานข้อมูล
      return r;  // ส่งผลลัพธ์ของงานกลับ
    } catch (e) {  // ถ้าเกิด error
      await c.rollback();  // ยกเลิกทุกอย่างที่ทำใน transaction
      if (e?.code === "ER_DUP_ENTRY") throw new ApiError(409, "EMPLOYEE_EMAIL_IN_USE", "Employee email is already in use");  // ถ้า error เพราะอีเมลซ้ำ (UNIQUE) ตอบ 409
      throw e;  // error อื่นส่งต่อออกไป
    } finally {  // ทำเสมอไม่ว่าสำเร็จหรือไม่
      c.release();  // คืน connection ให้ pool
    }  // จบ try/catch/finally
  }  // จบ #tx
}  // จบคลาส EmployeesRepository

const SELECT = `SELECT employee_id AS id,department_name AS department,LOWER(role_name) AS role,name,email,active FROM Employee`;  // SQL ส่วนต้นที่ใช้ซ้ำ: เลือกคอลัมน์พนักงาน (ตำแหน่งแปลงเป็นตัวเล็ก)
function record(row) {  // แปลงแถวจากฐานข้อมูลให้เป็นรูปแบบที่ใช้งานได้
  return { ...row, id: Number(row.id), active: Boolean(row.active) };  // id เป็น number และ active (0/1) เป็น true/false
}  // จบ record
function enforceRole(actorRole, targetRole) {  // ตรวจสิทธิ์ตอนสร้างพนักงาน
  if (actorRole !== "superadmin" && targetRole === "SUPERADMIN") throw new ApiError(403, "EMPLOYEE_ROLE_FORBIDDEN", "Management cannot create Superadmin accounts");  // ผู้ที่ไม่ใช่ superadmin สร้างบัญชี Superadmin ไม่ได้
  if (actorRole === "superadmin" && targetRole === "MANAGEMENT") throw new ApiError(403, "EMPLOYEE_ROLE_FORBIDDEN", "Superadmin cannot manage Management accounts");  // superadmin สร้างบัญชี Management ไม่ได้
}  // จบ enforceRole
function enforceUpdateRole(actorRole, beforeRole, targetRole) {  // ตรวจสิทธิ์ตอนแก้ไขพนักงาน (ดูทั้งตำแหน่งเดิมและตำแหน่งใหม่)
  if (actorRole === "superadmin" && (beforeRole === "management" || targetRole === "MANAGEMENT")) throw new ApiError(403, "EMPLOYEE_ROLE_FORBIDDEN", "Superadmin cannot manage Management accounts");  // superadmin แก้หรือเปลี่ยนใครเป็น Management ไม่ได้
  if (actorRole !== "superadmin" && (beforeRole === "superadmin" || targetRole === "SUPERADMIN")) throw new ApiError(403, "EMPLOYEE_ROLE_FORBIDDEN", "Management cannot manage Superadmin accounts");  // ผู้ที่ไม่ใช่ superadmin แก้หรือเปลี่ยนใครเป็น Superadmin ไม่ได้
}  // จบ enforceUpdateRole
