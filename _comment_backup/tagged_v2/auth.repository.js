export class AuthRepository {  // คลาสจัดการข้อมูลบัญชีผู้ใช้ (ตาราง Customer และ Employee) สำหรับล็อกอิน/สมัคร/โปรไฟล์
  constructor(pool) {  // รับ connection pool ของ MySQL
    this.pool = pool;  // เก็บ pool ไว้ใช้ยิง query
  }  // จบ constructor

  async createCustomer(data) {  // สมัครสมาชิกลูกค้าใหม่
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction
      const [result] = await connection.execute(  // เพิ่มลูกค้าใหม่
        `/* [REQ-03 / BR-24, BR-25] */INSERT INTO Customer  -- ลงตาราง Customer
           (full_name, email, phone, identity_type, identity_number,  -- คอลัมน์ชื่อ อีเมล เบอร์โทร ประเภทและเลขบัตร
            password_hash, member_status, registered_at, active)  -- รหัสผ่านที่ hash แล้ว สถานะสมาชิก เวลาสมัคร และสถานะใช้งาน
         VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', CURRENT_TIMESTAMP, TRUE)`,  // สถานะ ACTIVE เวลาปัจจุบัน และเปิดใช้งาน
        [  // ค่าที่แทน ? ตามลำดับ
          data.fullName,  // ชื่อ-นามสกุล
          data.email,  // อีเมล
          data.phone,  // เบอร์โทร
          data.identityType,  // ประเภทเอกสาร (บัตรประชาชน/พาสปอร์ต)
          data.identityNumber,  // เลขเอกสาร
          data.passwordHash  // รหัสผ่านที่ hash แล้ว (ไม่เก็บรหัสจริง)
        ]  // จบ array ค่า
      );  // จบ query

      const principal = await this.findCustomerById(result.insertId, connection);  // อ่านข้อมูลลูกค้าที่เพิ่งสร้าง (ใช้ connection เดียวกันใน transaction)

      await writeAudit(connection, {  // บันทึกประวัติการสมัคร
        entityType: "Customer",  // ประเภทข้อมูล
        entityId: result.insertId,  // รหัสลูกค้าใหม่
        action: "REGISTER",  // ชื่อการกระทำ REGISTER
        actor: { type: "customer", id: result.insertId },  // ผู้ทำคือลูกค้าคนนั้นเอง
        after: publicPrincipal(principal)  // ข้อมูลหลังสมัคร (ตัดรหัสผ่านออก)
      });  // จบ writeAudit
      await connection.commit();  // ยืนยัน transaction
      return principal;  // ส่งข้อมูลลูกค้ากลับ (ใช้สร้าง session ต่อ)
    } catch (error) {  // ถ้าเกิด error (เช่น อีเมลซ้ำ)
      await connection.rollback();  // ยกเลิก transaction
      throw error;  // ส่ง error ต่อ
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection
    }
  }  // จบ method createCustomer

  async findCustomerByEmail(email) {  // หาลูกค้าจากอีเมล (ใช้ตอนล็อกอิน)
    const [rows] = await this.pool.execute(  // ยิง query
      `/* [REQ-03 / BR-24] */${CUSTOMER_SELECT} WHERE email = ? LIMIT 1`,  // SQL ลูกค้าตามอีเมล เอาแค่ 1 แถว
      [email]  // ค่าที่แทน ?
    );  // จบ query
    return rows[0] ?? null;  // เจอส่งแถวกลับ ไม่เจอส่ง null
  }  // จบ method findCustomerByEmail

  async findEmployeeByEmail(email) {  // หาพนักงานจากอีเมล (ใช้ตอนล็อกอิน)
    const [rows] = await this.pool.execute(  // ยิง query
      `/* [REQ-12 / BR-19, BR-21] */${EMPLOYEE_SELECT} WHERE email = ? LIMIT 1`,  // SQL พนักงานตามอีเมล เอาแค่ 1 แถว
      [email]  // ค่าที่แทน ?
    );  // จบ query
    return rows[0] ?? null;  // เจอส่งแถวกลับ ไม่เจอส่ง null
  }  // จบ method findEmployeeByEmail

  async findCustomerById(id, executor = this.pool) {  // หาลูกค้าจากรหัส (executor = pool หรือ connection ใน transaction)
    const [rows] = await executor.execute(  // ยิง query
      `/* [REQ-03 / BR-24, BR-25] */${CUSTOMER_SELECT} WHERE customer_id = ? LIMIT 1`,  // SQL ลูกค้าตามรหัส
      [id]  // ค่าที่แทน ?
    );  // จบ query
    return rows[0] ?? null;  // เจอส่งแถวกลับ ไม่เจอส่ง null
  }  // จบ method findCustomerById

  async findEmployeeById(id) {  // หาพนักงานจากรหัส (ใช้ตรวจ session)
    const [rows] = await this.pool.execute(  // ยิง query
      `/* [REQ-12 / BR-19, BR-21] */${EMPLOYEE_SELECT} WHERE employee_id = ? LIMIT 1`,  // SQL พนักงานตามรหัส
      [id]  // ค่าที่แทน ?
    );  // จบ query
    return rows[0] ?? null;  // เจอส่งแถวกลับ ไม่เจอส่ง null
  }  // จบ method findEmployeeById

  async updateCustomerProfile(id, data) {  // ลูกค้าแก้ไขโปรไฟล์ (ชื่อ เบอร์โทร)
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction
      const before = await this.findCustomerById(id, connection);  // อ่านข้อมูลก่อนแก้
      await connection.execute(  // อัปเดตข้อมูล
        "/* [REQ-03 / BR-25] */ UPDATE Customer SET full_name = ?, phone = ? WHERE customer_id = ?",  // SQL แก้ชื่อและเบอร์โทรตามรหัสลูกค้า
        [data.fullName, data.phone, id]  // ค่าที่แทน ?
      );  // จบ query
      const after = await this.findCustomerById(id, connection);  // อ่านข้อมูลหลังแก้
      await writeAudit(connection, {  // บันทึกประวัติการแก้โปรไฟล์
        entityType: "Customer",  // ประเภทข้อมูล
        entityId: id,  // รหัสลูกค้า
        action: "PROFILE_UPDATE",  // ชื่อการกระทำ PROFILE_UPDATE
        actor: { type: "customer", id },  // ผู้ทำคือลูกค้าเอง
        before: publicPrincipal(before),  // ข้อมูลก่อนแก้ (ตัดรหัสผ่าน)
        after: publicPrincipal(after)  // ข้อมูลหลังแก้ (ตัดรหัสผ่าน)
      });  // จบ writeAudit
      await connection.commit();  // ยืนยัน transaction
      return after;  // ส่งข้อมูลหลังแก้กลับ
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      throw error;  // ส่ง error ต่อ
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection
    }
  }  // จบ method updateCustomerProfile

  async updateCustomerPassword(id, passwordHash) {  // ลูกค้าเปลี่ยนรหัสผ่าน (รับรหัสที่ hash แล้ว)
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction
      await connection.execute(  // อัปเดตรหัสผ่าน
        "/* [REQ-03 / BR-24] */ UPDATE Customer SET password_hash = ? WHERE customer_id = ?",  // SQL แก้ password_hash ตามรหัสลูกค้า
        [passwordHash, id]  // ค่าที่แทน ?
      );  // จบ query
      await writeAudit(connection, {  // บันทึกประวัติ (ไม่เก็บรหัสผ่าน)
        entityType: "Customer",  // ประเภทข้อมูล
        entityId: id,  // รหัสลูกค้า
        action: "PASSWORD_CHANGE",  // ชื่อการกระทำ PASSWORD_CHANGE
        actor: { type: "customer", id }  // ผู้ทำคือลูกค้าเอง
      });  // จบ writeAudit
      await connection.commit();  // ยืนยัน transaction
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      throw error;  // ส่ง error ต่อ
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection
    }
  }  // จบ method updateCustomerPassword

  async recordLogin(principal) {  // บันทึกการล็อกอิน
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction
      if (principal.type === "customer") {  // ถ้าเป็นลูกค้า
        await connection.execute(  // อัปเดตเวลาล็อกอินล่าสุด
          "/* [REQ-03 / BR-24] */ UPDATE Customer SET last_login_at = CURRENT_TIMESTAMP WHERE customer_id = ?",  // SQL ตั้ง last_login_at เป็นเวลาปัจจุบัน
          [principal.id]  // ค่าที่แทน ?
        );  // จบ query
      }  // จบเงื่อนไขลูกค้า
      await writeAudit(connection, {  // บันทึกประวัติการล็อกอิน
        entityType: principal.type === "customer" ? "Customer" : "Employee",  // ประเภทข้อมูลตามชนิดผู้ใช้
        entityId: principal.id,  // รหัสผู้ใช้
        action: "LOGIN",  // ชื่อการกระทำ LOGIN
        actor: { type: principal.type, id: principal.id },  // ผู้ทำ
        after: { type: principal.type, id: principal.id, email: principal.email }  // ข้อมูลที่บันทึก (ชนิด รหัส อีเมล)
      });  // จบ writeAudit
      await connection.commit();  // ยืนยัน transaction
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      throw error;  // ส่ง error ต่อ
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection
    }
  }  // จบ method recordLogin
}  // จบคลาส AuthRepository

const CUSTOMER_SELECT = `  -- SQL ส่วนต้นของลูกค้า
  SELECT customer_id AS id, 'customer' AS type, full_name AS fullName,  -- รหัส ชนิดผู้ใช้ customer และชื่อ
         email, phone, identity_type AS identityType,  -- อีเมล เบอร์โทร ประเภทเอกสาร
         identity_number AS identityNumber, password_hash AS passwordHash,  -- เลขเอกสาร และรหัสผ่านที่ hash
         member_status AS memberStatus, registered_at AS registeredAt, active  -- สถานะสมาชิก เวลาสมัคร สถานะใช้งาน
  FROM Customer`;  // จากตาราง Customer

const EMPLOYEE_SELECT = `  -- SQL ส่วนต้นของพนักงาน
  SELECT employee_id AS id, 'employee' AS type, name,  -- รหัส ชนิดผู้ใช้ employee และชื่อ
         email, department_name AS departmentName, role_name AS roleName,  -- อีเมล แผนก และตำแหน่ง
         password_hash AS passwordHash, active  -- รหัสผ่านที่ hash และสถานะใช้งาน
  FROM Employee`;  // จากตาราง Employee

export async function writeAudit(executor, event) {  // ฟังก์ชันกลางบันทึกประวัติลง AuditLog (ทุกโมดูลเรียกใช้)
  const actorType = event.actor?.type?.toUpperCase() || "SYSTEM";  // ชนิดผู้ทำเป็นตัวใหญ่ ถ้าไม่มีให้เป็น SYSTEM
  const customerId = actorType === "CUSTOMER" ? event.actor.id : null;  // ถ้าผู้ทำเป็นลูกค้าเก็บรหัสลูกค้า
  const employeeId = actorType === "EMPLOYEE" ? event.actor.id : null;  // ถ้าผู้ทำเป็นพนักงานเก็บรหัสพนักงาน
  await executor.execute(  // เพิ่มแถวประวัติ
    `/* [REQ-12 / BR-22, BR-23] */INSERT INTO AuditLog  -- ลงตาราง AuditLog
       (entity_type, entity_id, action, actor_type,  -- คอลัมน์ประเภทข้อมูล รหัส การกระทำ ชนิดผู้ทำ
        actor_customer_id, actor_employee_id, before_data, after_data, reason)  -- รหัสผู้ทำ ข้อมูลก่อน/หลัง และเหตุผล
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,  // ค่าทั้ง 9 ช่อง
    [  // ค่าที่แทน ?
      event.entityType,  // ประเภทข้อมูล
      event.entityId,  // รหัสข้อมูล
      event.action,  // ชื่อการกระทำ
      actorType,  // ชนิดผู้ทำ
      customerId,  // รหัสลูกค้า (หรือ null)
      employeeId,  // รหัสพนักงาน (หรือ null)
      jsonOrNull(event.before),  // ข้อมูลก่อนแก้เป็น JSON
      jsonOrNull(event.after),  // ข้อมูลหลังแก้เป็น JSON
      event.reason ?? null  // เหตุผล ถ้าไม่มีให้เป็น null
    ]  // จบ array ค่า
  );  // จบ query
}  // จบ writeAudit

function jsonOrNull(value) {  // แปลงค่าเป็น JSON
  return value === undefined || value === null  // ถ้าไม่มีค่า
    ? null  // ให้เป็น null
    : JSON.stringify(sanitizeAuditData(value));  // ไม่งั้นตัดข้อมูลลับออกแล้วแปลงเป็น JSON
}  // จบ jsonOrNull

export function sanitizeAuditData(value) {  // ตัดข้อมูลลับออกก่อนบันทึก (เรียกตัวเองซ้ำกับข้อมูลซ้อน)
  if (Array.isArray(value)) return value.map(sanitizeAuditData);  // ถ้าเป็น array ทำทีละตัว
  if (value instanceof Error) return {};  // ถ้าเป็น Error ไม่เก็บอะไรเลย
  if (!value || typeof value !== "object") return value;  // ถ้าไม่ใช่ object ส่งค่ากลับตามเดิม
  return Object.fromEntries(  // สร้าง object ใหม่
    Object.entries(value)  // จากทุกคู่ key/value
      .filter(([key]) => !/(password|hash|token|cookie|secret|message|details|stack|sql|errno|sqlstate)/i.test(key))  // ตัด key ที่เกี่ยวกับรหัสผ่าน token ข้อความ หรือรายละเอียด error ออก
      .map(([key, item]) => [key, sanitizeAuditData(item)])  // ทำซ้ำกับค่าข้างใน
  );  // จบ fromEntries
}  // จบ sanitizeAuditData

function publicPrincipal(principal) {  // ตัดรหัสผ่านออกจากข้อมูลผู้ใช้
  const { passwordHash: _passwordHash, ...safe } = principal;  // แยก passwordHash ออก เหลือแต่ข้อมูลที่ปลอดภัย
  return safe;  // ส่งข้อมูลที่ปลอดภัยกลับ
}  // จบ publicPrincipal
