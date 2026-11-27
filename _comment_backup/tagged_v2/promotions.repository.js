import { ApiError } from "../../middleware/errors.js";  // นำเข้าคลาส error ที่มีรหัส HTTP
import { writeAudit } from "../auth/repository.js";  // นำเข้าฟังก์ชันบันทึก AuditLog

export class PromotionsRepository {  // คลาสจัดการโปรโมชันและสถานที่ท่องเที่ยว/ทริป (ตาราง Promotion และ Service)
  constructor(pool) { this.pool = pool; }  // รับ connection pool แล้วเก็บไว้

  async listPromotions() {  // ดึงโปรโมชันทั้งหมด
    const [rows] = await this.pool.execute(`/* [REQ-04 / BR-53] */${PROMOTION_SELECT} ORDER BY priority, id`);  // เรียงตามลำดับความสำคัญ (priority) แล้วตามรหัส
    return rows.map(promotionRecord);  // แปลงแต่ละแถวด้วย promotionRecord แล้วส่งกลับ
  }  // จบ method listPromotions

  async savePromotion(id, input, employeeId) {  // สร้างหรือแก้ไขโปรโมชัน (มี id = แก้ไข, ไม่มี id = สร้างใหม่)
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      let before = null;  // ข้อมูลก่อนแก้ (ตอนสร้างใหม่จะเป็น null)
      let resultId = id;  // รหัสโปรโมชันที่จะใช้ต่อ
      if (id) {  // กรณีแก้ไข
        const [rows] = await connection.execute(`/* [REQ-04 / BR-53] */${PROMOTION_SELECT} WHERE promotion_id = ? FOR UPDATE`, [id]);  // อ่านโปรโมชันเดิมและล็อกแถว
        if (!rows[0]) throw new ApiError(404, "PROMOTION_NOT_FOUND", "Promotion was not found");  // ไม่พบ → 404
        before = promotionRecord(rows[0]);  // เก็บข้อมูลเดิมไว้บันทึก Audit
        await connection.execute(`/* [REQ-04 / BR-53] */  -- อัปเดตโปรโมชัน
          UPDATE Promotion SET code = ?, name = ?, discount_percent = ?, priority = ?,  -- ตั้งค่ารหัสโค้ด ชื่อ เปอร์เซ็นต์ส่วนลด ลำดับความสำคัญ
            valid_from = ?, valid_until = ?, active = ? WHERE promotion_id = ?  -- วันเริ่ม วันสิ้นสุด และสถานะเปิดใช้ ของโปรโมชันตามรหัส
        `, [input.code, input.name, input.discountPercent, input.priority, input.validFrom, input.validUntil, input.active, id]);  // ค่าที่แทน ? ตามลำดับ
      } else {  // กรณีสร้างใหม่
        const [result] = await connection.execute(`/* [REQ-04 / BR-53] */  -- เพิ่มโปรโมชันใหม่
          INSERT INTO Promotion  -- ลงตาราง Promotion
            (code, name, discount_percent, priority, valid_from, valid_until, active, created_by)  -- คอลัมน์ที่จะบันทึก (รวมผู้สร้าง)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)  -- ค่าทั้ง 8 ช่อง
        `, [input.code, input.name, input.discountPercent, input.priority, input.validFrom, input.validUntil, input.active, employeeId]);  // ค่าที่แทน ? ตามลำดับ
        resultId = Number(result.insertId);  // เอารหัสที่เพิ่งสร้าง
      }  // จบ if/else
      const [afterRows] = await connection.execute(`/* [REQ-04 / BR-53] */${PROMOTION_SELECT} WHERE promotion_id = ?`, [resultId]);  // อ่านโปรโมชันหลังบันทึก
      const after = promotionRecord(afterRows[0]);  // แปลงรูปแบบข้อมูล
      await writeAudit(connection, {  // บันทึกประวัติ
        entityType: "Promotion", entityId: resultId,  // ประเภทข้อมูลและรหัส
        action: id ? "PROMOTION_UPDATED" : "PROMOTION_CREATED",  // ถ้ามี id คือแก้ไข ไม่งั้นคือสร้างใหม่
        actor: { type: "employee", id: employeeId }, before, after  // ผู้ทำ ข้อมูลก่อนและหลัง
      });  // จบ writeAudit
      return after;  // ส่งโปรโมชันกลับ
    }, "PROMOTION_CODE_IN_USE", "Promotion code is already in use");  // จบ transaction — ถ้ารหัสโค้ดซ้ำจะตอบ 409 PROMOTION_CODE_IN_USE
  }  // จบ method savePromotion

  async listAttractions() {  // ดึงสถานที่ท่องเที่ยวที่แสดงให้ลูกค้าเห็น
    const [rows] = await this.pool.execute(`/* [REQ-11 / BR-73] */${ATTRACTION_SELECT}  -- ใช้ SQL ส่วนต้นของสถานที่
      WHERE service_kind = 'ATTRACTION' AND visible = TRUE AND active = TRUE ORDER BY id`);  // เฉพาะประเภท ATTRACTION ที่แสดงผลและเปิดใช้อยู่
    return rows.map(attractionRecord);  // แปลงข้อมูลแล้วส่งกลับ
  }  // จบ method listAttractions

  async listManageableAttractions() {  // ดึงสถานที่และทริปทั้งหมดสำหรับพนักงานจัดการ
    const [rows] = await this.pool.execute(`/* [REQ-11 / BR-73, REQ-09 / BR-46] */${ATTRACTION_SELECT}  -- ใช้ SQL ส่วนต้นของสถานที่
      WHERE service_kind IN ('ATTRACTION', 'TOUR') ORDER BY id`);  // ทั้ง ATTRACTION และ TOUR (รวมที่ซ่อนอยู่)
    return rows.map(attractionRecord);  // แปลงข้อมูลแล้วส่งกลับ
  }  // จบ method listManageableAttractions

  async saveAttraction(id, input, employeeId) {  // สร้างหรือแก้ไขสถานที่/ทริป
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      let before = null;  // ข้อมูลก่อนแก้
      let resultId = id;  // รหัสที่จะใช้ต่อ
      if (id) {  // กรณีแก้ไข
        const [rows] = await connection.execute(`/* [REQ-11 / BR-73] */${ATTRACTION_SELECT}  -- อ่านข้อมูลเดิม
          WHERE service_id = ? AND service_kind IN ('ATTRACTION', 'TOUR') FOR UPDATE`, [id]);  // ตามรหัส ต้องเป็น ATTRACTION หรือ TOUR และล็อกแถว
        if (!rows[0]) throw new ApiError(404, "ATTRACTION_NOT_FOUND", "Attraction was not found");  // ไม่พบ → 404
        before = attractionRecord(rows[0]);  // เก็บข้อมูลเดิม
        if (input.tripType) {  // ถ้าเป็นทริป (มีประเภททริป)
          await connection.execute(`/* [REQ-09 / BR-46, BR-49] */  -- อัปเดตเป็นทัวร์
            UPDATE Service SET name = ?, service_kind = 'TOUR', charge_unit = 'PER_PERSON_PER_ROUND',  -- ตั้งชื่อ ประเภท TOUR และคิดเงินต่อคนต่อรอบ
              default_rate = 0, included_in_room = FALSE, description = ?, image_reference = ?, season = ?,  -- ราคาเริ่มต้น 0 ไม่รวมในค่าห้อง พร้อมรายละเอียด รูป และฤดูกาล
              visible = ?, schedule_json = ?, active = ? WHERE service_id = ?  -- การแสดงผล ตารางเวลา (JSON) และสถานะเปิดใช้
          `, [input.name, input.description, input.imageReference, input.season,  // ค่าที่แทน ?
            input.visible, JSON.stringify(input.schedule), input.active, id]);  // แปลงตารางเวลาเป็น JSON
        } else {  // ถ้าเป็นสถานที่ธรรมดา
          await connection.execute(`/* [REQ-11 / BR-73] */  -- อัปเดตสถานที่
            UPDATE Service SET name = ?, description = ?, image_reference = ?, season = ?,  -- ตั้งชื่อ รายละเอียด รูป และฤดูกาล
              visible = ?, schedule_json = ?, active = ? WHERE service_id = ?  -- การแสดงผล ตารางเวลา และสถานะ
          `, [input.name, input.description, input.imageReference, input.season,  // ค่าที่แทน ?
            input.visible, JSON.stringify(input.schedule), input.active, id]);  // แปลงตารางเวลาเป็น JSON
        }  // จบ if/else ประเภท
      } else {  // กรณีสร้างใหม่
        const [result] = input.tripType  // เลือก INSERT ตามว่าเป็นทริปหรือไม่
          ? await connection.execute(`/* [REQ-09 / BR-46, BR-49] */  -- ถ้าเป็นทริป
              INSERT INTO Service  -- เพิ่มลงตาราง Service
                (name, service_kind, description, image_reference, season, visible,  -- คอลัมน์ชื่อ ประเภท รายละเอียด รูป ฤดูกาล การแสดงผล
                 schedule_json, charge_unit, default_rate, included_in_room, active)  -- ตารางเวลา หน่วยคิดเงิน ราคา รวมในห้อง สถานะ
              VALUES (?, 'TOUR', ?, ?, ?, ?, ?, 'PER_PERSON_PER_ROUND', 0, FALSE, ?)  -- ค่า: ประเภท TOUR คิดต่อคนต่อรอบ ราคา 0
            `, [input.name, input.description, input.imageReference, input.season,  // ค่าที่แทน ?
              input.visible, JSON.stringify(input.schedule), input.active])  // แปลงตารางเวลาเป็น JSON
          : await connection.execute(`/* [REQ-11 / BR-73] */  -- ถ้าเป็นสถานที่ธรรมดา
              INSERT INTO Service  -- เพิ่มลงตาราง Service
                (name, service_kind, description, image_reference, season, visible,  -- คอลัมน์เหมือนกัน
                 schedule_json, charge_unit, default_rate, included_in_room, active)  -- คอลัมน์เหมือนกัน
              VALUES (?, 'ATTRACTION', ?, ?, ?, ?, ?, 'CONTENT', 0, FALSE, ?)  -- ค่า: ประเภท ATTRACTION หน่วยคิดเงิน CONTENT (แค่เนื้อหา ไม่คิดเงิน)
            `, [input.name, input.description, input.imageReference, input.season,  // ค่าที่แทน ?
              input.visible, JSON.stringify(input.schedule), input.active]);  // แปลงตารางเวลาเป็น JSON
        resultId = Number(result.insertId);  // เอารหัสที่เพิ่งสร้าง
      }  // จบ if/else
      const [afterRows] = await connection.execute(`/* [REQ-11 / BR-73] */${ATTRACTION_SELECT} WHERE service_id = ?`, [resultId]);  // อ่านข้อมูลหลังบันทึก
      const after = attractionRecord(afterRows[0]);  // แปลงรูปแบบข้อมูล
      await writeAudit(connection, {  // บันทึกประวัติ
        entityType: "Service", entityId: resultId,  // ประเภทข้อมูลและรหัส
        action: id ? "ATTRACTION_UPDATED" : "ATTRACTION_CREATED",  // แก้ไขหรือสร้างใหม่
        actor: { type: "employee", id: employeeId }, before, after  // ผู้ทำ ข้อมูลก่อนและหลัง
      });  // จบ writeAudit
      return after;  // ส่งข้อมูลกลับ
    }, "ATTRACTION_NAME_IN_USE", "Attraction name is already in use");  // จบ transaction — ชื่อซ้ำจะตอบ 409 ATTRACTION_NAME_IN_USE
  }  // จบ method saveAttraction

  async #transaction(work, duplicateCode, duplicateMessage) {  // ตัวช่วยเปิด transaction พร้อมกำหนดข้อความ error กรณีข้อมูลซ้ำ
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction
      const result = await work(connection);  // รันงานที่ส่งเข้ามา
      await connection.commit();  // ยืนยันข้อมูล
      return result;  // ส่งผลกลับ
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      if (error?.code === "ER_DUP_ENTRY") throw new ApiError(409, duplicateCode, duplicateMessage);  // ถ้าข้อมูลซ้ำ (UNIQUE) ตอบ 409 ด้วยรหัสที่กำหนด
      throw error;  // error อื่นส่งต่อ
    } finally { connection.release(); }  // คืน connection เสมอ
  }  // จบ #transaction
}  // จบคลาส PromotionsRepository

const PROMOTION_SELECT = `  -- SQL ส่วนต้นของโปรโมชัน
  SELECT promotion_id AS id, code, name, CAST(discount_percent AS CHAR) AS discountPercent,  -- รหัส โค้ด ชื่อ และเปอร์เซ็นต์ส่วนลด (เป็นข้อความ)
         priority, valid_from AS validFrom, valid_until AS validUntil, active,  -- ลำดับความสำคัญ ช่วงวันที่ใช้ได้ และสถานะ
         created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt  -- ผู้สร้าง เวลาสร้างและแก้ไข
  FROM Promotion`;  // จากตาราง Promotion

const ATTRACTION_SELECT = `  -- SQL ส่วนต้นของสถานที่/ทริป
  SELECT service_id AS id, name, service_kind AS serviceKind, description,  -- รหัส ชื่อ ประเภท และรายละเอียด
         image_reference AS imageReference, season, visible, schedule_json AS schedule,  -- รูป ฤดูกาล การแสดงผล และตารางเวลา
         active, created_at AS createdAt, updated_at AS updatedAt  -- สถานะ เวลาสร้างและแก้ไข
  FROM Service`;  // จากตาราง Service

function promotionRecord(row) {  // แปลงแถวโปรโมชัน
  return { ...row, id: Number(row.id), priority: Number(row.priority), active: Boolean(row.active), createdBy: row.createdBy == null ? null : Number(row.createdBy) };  // แปลงรหัส/ลำดับเป็น number และ active เป็น true/false
}  // จบ promotionRecord

function attractionRecord(row) {  // แปลงแถวสถานที่
  return { ...row, id: Number(row.id), visible: Boolean(row.visible), active: Boolean(row.active) };  // แปลงรหัสเป็น number และ visible/active เป็น true/false
}  // จบ attractionRecord
