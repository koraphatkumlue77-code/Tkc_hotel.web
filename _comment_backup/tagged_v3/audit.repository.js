export class AuditRepository {  // คลาสจัดการข้อมูลประวัติการแก้ไข (ตาราง AuditLog)
  constructor(pool) {  // รับ connection pool ของ MySQL ตอนสร้าง object
    this.pool = pool;  // เก็บ pool ไว้ใช้ยิง query ในทุก method
  }  // จบ constructor
  async list({ page, limit, entityType, action, employeeId }) {  // ดึงรายการ AuditLog แบบแบ่งหน้า พร้อมตัวกรอง (ประเภทข้อมูล/การกระทำ/พนักงาน)
    const clauses = [], values = [];  // clauses = เงื่อนไข WHERE ที่จะต่อกัน, values = ค่าที่จะแทน ? ตามลำดับ
    if (entityType) {  // ถ้ามีการกรองตามประเภทข้อมูล (เช่น Booking, Payment)
      clauses.push("entity_type=?");  // เพิ่มเงื่อนไขกรองคอลัมน์ entity_type
      values.push(entityType);  // ใส่ค่าที่จะแทนเครื่องหมาย ?
    }  // จบเงื่อนไข entityType
    if (action) {  // ถ้ามีการกรองตามชนิดการกระทำ (เช่น BOOKING_CREATED)
      clauses.push("action=?");  // เพิ่มเงื่อนไขกรองคอลัมน์ action
      values.push(action);  // ใส่ค่า action ที่ต้องการ
    }  // จบเงื่อนไข action
    if (employeeId) {  // ถ้ามีการกรองตามพนักงานที่ทำรายการ
      clauses.push("actor_employee_id=?");  // เพิ่มเงื่อนไขกรองคอลัมน์ actor_employee_id
      values.push(employeeId);  // ใส่รหัสพนักงาน
    }  // จบเงื่อนไข employeeId
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";  // ถ้ามีเงื่อนไขให้รวมเป็น WHERE ... AND ... ถ้าไม่มีให้เป็นค่าว่าง
    const [[count]] = await this.pool.execute(`SELECT COUNT(*) AS total FROM AuditLog ${where}`, values);  // นับจำนวนแถวทั้งหมดที่ตรงเงื่อนไข (ใช้ทำ pagination)
    const [rows] = await this.pool.execute(`/* BR-23 หน้าประวัติของฝ่ายบริหาร (REQ-12) */SELECT audit_log_id AS id,entity_type AS entityType,entity_id AS entityId,action,actor_type AS actorType,actor_customer_id AS actorCustomerId,actor_employee_id AS actorEmployeeId,before_data AS beforeData,after_data AS afterData,reason,created_at AS createdAt FROM AuditLog ${where} ORDER BY audit_log_id DESC LIMIT ? OFFSET ?`, [...values, limit, (page - 1) * limit]);  // ดึงข้อมูล AuditLog เรียงจากใหม่ไปเก่า เฉพาะหน้าที่ขอ (OFFSET = ข้ามแถวของหน้าก่อนหน้า)
    return {  // ส่งผลลัพธ์กลับไปให้ service
      data: rows.map(row => ({  // แปลงข้อมูลแต่ละแถวให้อยู่ในรูปที่ frontend ใช้ได้
        ...row,  // คัดลอกทุกฟิลด์เดิมของแถว
        id: Number(row.id),  // แปลงรหัส log จาก BigInt/string เป็น number
        entityId: Number(row.entityId),  // แปลงรหัสข้อมูลที่ถูกแก้เป็น number
        actorCustomerId: row.actorCustomerId == null ? null : Number(row.actorCustomerId),  // ถ้าผู้ทำเป็นลูกค้าให้แปลงเป็น number ถ้าไม่ใช่ให้เป็น null
        actorEmployeeId: row.actorEmployeeId == null ? null : Number(row.actorEmployeeId)  // ถ้าผู้ทำเป็นพนักงานให้แปลงเป็น number ถ้าไม่ใช่ให้เป็น null
      })),  // จบการแปลงข้อมูลแต่ละแถว
      meta: { page, limit, total: Number(count.total) }  // ข้อมูลการแบ่งหน้า: หน้าปัจจุบัน จำนวนต่อหน้า และจำนวนทั้งหมด
    };  // จบ object ผลลัพธ์
  }  // จบ method list
}  // จบคลาส AuditRepository
