/**
 * โครงสร้างไฟล์: api/modules/auth/repository.js
 * หน้าที่: ติดต่อฐานข้อมูลของโมดูล การยืนยันตัวตนและ Session
 * ลำดับการทำงาน: รับคำสั่งจาก service → ทำ SQL/transaction → คืนข้อมูลจากฐานข้อมูล
 */

// SQL สำหรับบัญชี Customer/Employee, login, profile, password และการเขียน AuditLog
export class AuthRepository {
  constructor(pool) {
    this.pool = pool; // MySQL connection pool ที่ทุก method ใช้ร่วมกัน
  }

  // สมัคร Customer ใหม่: INSERT บัญชี → อ่านข้อมูลกลับ → เขียน REGISTER audit
  // ใช้ transaction เพื่อไม่ให้เกิดกรณีสร้างบัญชีสำเร็จแต่ AuditLog ไม่ถูกบันทึก
  async createCustomer(data) {
    const connection = await this.pool.getConnection(); // แยก connection สำหรับ transaction นี้
    try {
      await connection.beginTransaction(); // เริ่มชุดคำสั่งที่ต้องสำเร็จหรือยกเลิกพร้อมกัน
      const [result] = await connection.execute(
        `INSERT INTO Customer
           (full_name, email, phone, identity_type, identity_number,
            password_hash, member_status, registered_at, active)
         VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', CURRENT_TIMESTAMP, TRUE)`,
        [
          data.fullName,
          data.email,
          data.phone,
          data.identityType,
          data.identityNumber,
          data.passwordHash
        ]
      );
      // อ่าน Customer ที่เพิ่งเพิ่ม โดยใช้ connection เดิมเพื่อให้อยู่ใน transaction เดียวกัน
      const principal = await this.findCustomerById(result.insertId, connection);

      // บันทึกผู้กระทำและข้อมูลหลังสมัคร โดย publicPrincipal จะตัด passwordHash ออก
      await writeAudit(connection, {
        entityType: "Customer",
        entityId: result.insertId,
        action: "REGISTER",
        actor: { type: "customer", id: result.insertId },
        after: publicPrincipal(principal)
      });
      await connection.commit(); // ยืนยันทั้ง Customer และ AuditLog
      return principal; // คืนข้อมูลบัญชีให้ AuthService
    } catch (error) {
      await connection.rollback(); // ยกเลิกทุกคำสั่งเมื่อขั้นตอนใดขั้นตอนหนึ่งล้มเหลว
      throw error; // ส่ง error ให้ service/error middleware จัดการต่อ
    } finally {
      connection.release(); // คืน connection ให้ pool เสมอ
    }
  }

  // ค้นหา Customer ด้วยอีเมล ใช้ระหว่างตรวจข้อมูล Login
  async findCustomerByEmail(email) {
    const [rows] = await this.pool.execute(
      `${CUSTOMER_SELECT} WHERE email = ? LIMIT 1`,
      [email]
    );
    return rows[0] ?? null; // ไม่พบข้อมูลให้คืน null แทน undefined
  }

  // ค้นหา Employee ด้วยอีเมล ใช้ Login ร่วมกับ Customer แต่แยกตาราง
  async findEmployeeByEmail(email) {
    const [rows] = await this.pool.execute(
      `${EMPLOYEE_SELECT} WHERE email = ? LIMIT 1`,
      [email]
    );
    return rows[0] ?? null;
  }

  // ค้นหา Customer ด้วย ID; executor รองรับทั้ง pool ปกติและ connection ใน transaction
  async findCustomerById(id, executor = this.pool) {
    const [rows] = await executor.execute(
      `${CUSTOMER_SELECT} WHERE customer_id = ? LIMIT 1`,
      [id]
    );
    return rows[0] ?? null;
  }

  // ค้นหา Employee ด้วย ID สำหรับการคืนค่า session ปัจจุบัน
  async findEmployeeById(id) {
    const [rows] = await this.pool.execute(
      `${EMPLOYEE_SELECT} WHERE employee_id = ? LIMIT 1`,
      [id]
    );
    return rows[0] ?? null;
  }

  // แก้ชื่อและเบอร์โทร พร้อมเก็บข้อมูลก่อน/หลังลง AuditLog
  async updateCustomerProfile(id, data) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const before = await this.findCustomerById(id, connection); // snapshot ก่อนแก้
      await connection.execute(
        "UPDATE Customer SET full_name = ?, phone = ? WHERE customer_id = ?",
        [data.fullName, data.phone, id]
      );
      const after = await this.findCustomerById(id, connection); // snapshot หลังแก้
      await writeAudit(connection, {
        entityType: "Customer",
        entityId: id,
        action: "PROFILE_UPDATE",
        actor: { type: "customer", id },
        before: publicPrincipal(before),
        after: publicPrincipal(after)
      });
      await connection.commit();
      return after;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  // เปลี่ยน password hash และบันทึกเฉพาะเหตุการณ์ โดยไม่เก็บค่ารหัสผ่านใน audit
  async updateCustomerPassword(id, passwordHash) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute(
        "UPDATE Customer SET password_hash = ? WHERE customer_id = ?",
        [passwordHash, id]
      );
      await writeAudit(connection, {
        entityType: "Customer",
        entityId: id,
        action: "PASSWORD_CHANGE",
        actor: { type: "customer", id }
      });
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  // บันทึกเวลา Login ล่าสุดของ Customer และเขียน LOGIN audit ของผู้ใช้ทุกประเภท
  async recordLogin(principal) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      if (principal.type === "customer") {
        await connection.execute(
          "UPDATE Customer SET last_login_at = CURRENT_TIMESTAMP WHERE customer_id = ?",
          [principal.id]
        );
      }
      await writeAudit(connection, {
        entityType: principal.type === "customer" ? "Customer" : "Employee",
        entityId: principal.id,
        action: "LOGIN",
        actor: { type: principal.type, id: principal.id },
        after: { type: principal.type, id: principal.id, email: principal.email }
      });
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }
}

// รูปแบบ SELECT กลางของ Customer พร้อมแปลง snake_case เป็น camelCase
const CUSTOMER_SELECT = `
  SELECT customer_id AS id, 'customer' AS type, full_name AS fullName,
         email, phone, identity_type AS identityType,
         identity_number AS identityNumber, password_hash AS passwordHash,
         member_status AS memberStatus, registered_at AS registeredAt, active
  FROM Customer`;

// รูปแบบ SELECT กลางของ Employee และเพิ่ม type เพื่อแยกชนิด principal
const EMPLOYEE_SELECT = `
  SELECT employee_id AS id, 'employee' AS type, name,
         email, department_name AS departmentName, role_name AS roleName,
         password_hash AS passwordHash, active
  FROM Employee`;

// เขียนเหตุการณ์ลง AuditLog โดยแยก actor ID ตามประเภท Customer/Employee
export async function writeAudit(executor, event) {
  const actorType = event.actor?.type?.toUpperCase() || "SYSTEM"; // ไม่มี actor ให้ถือว่า SYSTEM
  const customerId = actorType === "CUSTOMER" ? event.actor.id : null;
  const employeeId = actorType === "EMPLOYEE" ? event.actor.id : null;
  await executor.execute(
    `INSERT INTO AuditLog
       (entity_type, entity_id, action, actor_type,
        actor_customer_id, actor_employee_id, before_data, after_data, reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      event.entityType,
      event.entityId,
      event.action,
      actorType,
      customerId,
      employeeId,
      jsonOrNull(event.before),
      jsonOrNull(event.after),
      event.reason ?? null
    ]
  );
}

// แปลงข้อมูลก่อน/หลังเป็น JSON หลังจากกรองข้อมูลลับแล้ว; ไม่มีค่าให้เก็บ NULL
function jsonOrNull(value) {
  return value === undefined || value === null
    ? null
    : JSON.stringify(sanitizeAuditData(value));
}

// เดินตรวจ object/array แบบ recursive และตัด password, token, SQL และข้อมูล error
export function sanitizeAuditData(value) {
  if (Array.isArray(value)) return value.map(sanitizeAuditData);
  if (value instanceof Error) return {};
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !/(password|hash|token|cookie|secret|message|details|stack|sql|errno|sqlstate)/i.test(key))
      .map(([key, item]) => [key, sanitizeAuditData(item)])
  );
}

// สร้าง principal สำหรับเปิดเผยภายนอกโดยนำ passwordHash ออก
function publicPrincipal(principal) {
  const { passwordHash: _passwordHash, ...safe } = principal;
  return safe;
}
