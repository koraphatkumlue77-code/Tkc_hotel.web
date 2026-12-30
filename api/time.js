/**
 * โครงสร้างไฟล์: api/time.js
 * หน้าที่: ฟังก์ชันวันที่/เวลาที่หลายโมดูลใช้ร่วมกัน
 * ลำดับการทำงาน: รับ Date หรือข้อความเวลา → คืนข้อความรูปแบบที่ MySQL และหน้าเว็บใช้
 */

// วันที่ตามเวลาไทย (YYYY-MM-DD) ไม่ส่งค่ามา = วันนี้
// ห้ามใช้ toISOString() แทน เพราะเป็นเวลา UTC ช่วงเที่ยงคืนถึง 7 โมงเช้าจะได้วันที่ของเมื่อวาน
export function bangkokDate(value = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {  // en-CA ให้รูปแบบ YYYY-MM-DD
    timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(value);
}

// เติมวินาทีให้เวลา HH:MM เป็น HH:MM:SS เพื่อเทียบกับคอลัมน์ TIME ของ MySQL ได้ตรงกัน
export function normalizeTime(value) {
  const text = String(value);
  return text.length === 5 ? `${text}:00` : text;
}
