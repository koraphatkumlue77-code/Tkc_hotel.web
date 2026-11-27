# TEST_INDEX: TC → หน้าเว็บ → ไฟล์:บรรทัด

วิธีค้น: VS Code กด Cmd+Shift+F → เปิด ab (Match Whole Word) → พิมพ์ `TC-04`
รันเทสต์: `cd api && npm run test:db` (ต้องเปิด MySQL ก่อน)

ผลรันจริง 23 พ.ย. 2026: 55 tests (50 เทสต์ + 5 subtests ของ TC-47) ผ่าน 51 ไม่ผ่าน 4 → TC-11, TC-12, TC-28, TC-37

| TC | หน้าเว็บ | ทดสอบบนหน้าเว็บ | ไฟล์:บรรทัด | ผล |
|---|---|---|---|---|
| TC-01 | ลูกค้า: เข้าสู่ระบบ | ล็อกอินแล้วกดรีเฟรช ยังอยู่ในระบบ | api/integration/auth.test.js:24 | PASS |
| TC-02 | ลูกค้า: จองห้อง | กดจองห้อง แล้วดูราคา/บริการในใบจอง | api/integration/bookings.test.js:21 | PASS |
| TC-03 | ลูกค้า: จองห้อง | จองเกินจำนวนคน หรือวันทับกัน ต้องถูกปฏิเสธ | api/integration/bookings.test.js:84 | PASS |
| TC-04 | ลูกค้า: จองห้อง | สองบัญชีจองห้องสุดท้ายพร้อมกัน สำเร็จได้ 1 | api/integration/bookings.test.js:139 | PASS |
| TC-05 | ลูกค้า: จองห้อง | ใส่โค้ดโปรโมชัน ดูยอดหลังลด | api/integration/bookings.test.js:163 | PASS |
| TC-06 | ลูกค้า: ประวัติการจอง | เมนูการจองของฉัน เห็นเฉพาะของตัวเอง | api/integration/bookings.test.js:227 | PASS |
| TC-07 | ลูกค้า: ประวัติการจอง | กดยกเลิกการจอง ห้องกลับมาว่าง | api/integration/bookings.test.js:282 | PASS |
| TC-08 | ลูกค้า: จองห้อง | ยอดเงินเกินที่ระบบรับได้ ต้องถูกปฏิเสธ | api/integration/bookings.test.js:537 | PASS |
| TC-09 | ลูกค้า: ชำระเงิน | อัปโหลดสลิป ส่งซ้ำไม่สร้างไฟล์ใหม่ | api/integration/payments.test.js:25 | PASS |
| TC-10 | ลูกค้า: ชำระเงิน | ดูยอดมัดจำ ไม่รวมค่าบริการ | api/integration/payments.test.js:76 | PASS |
| TC-11 | ต้อนรับ: รับเงิน Check-in/out | รับเงินค่าห้องตอน Check-in ค่าบริการตอน Check-out | api/integration/payments.test.js:93 | FAIL |
| TC-12 | ลูกค้า: ชำระเงิน | ส่งสลิปของคนอื่น/หลัง hold หมด ต้องถูกปฏิเสธ | api/integration/payments.test.js:198 | FAIL |
| TC-13 | ลูกค้า: ชำระเงิน | ส่งสลิปตอน hold ใกล้หมด ห้องไม่ทับกับการจองใหม่ | api/integration/payments.test.js:235 | PASS |
| TC-14 | ลูกค้า: ชำระเงิน | สลิปถูกปฏิเสธ ส่งใหม่ได้ใน 30 นาที | api/integration/payments.test.js:266 | PASS |
| TC-15 | ลูกค้า: ชำระเงิน | ส่งใหม่หลัง hold หมด ต้องถูกปฏิเสธ | api/integration/payments.test.js:317 | PASS |
| TC-16 | บัญชี: ตรวจสลิป | เปิดคิวตรวจสลิป ไฟล์เปิดได้เฉพาะเจ้าของ/พนักงาน | api/integration/payments.test.js:342 | PASS |
| TC-17 | บัญชี: ตรวจสลิป | กดอนุมัติ/ปฏิเสธสลิป | api/integration/payments.test.js:402 | PASS |
| TC-18 | บัญชี: ตรวจสลิป | สองคนกดตรงข้ามพร้อมกัน ผลต้องตรงกัน | api/integration/payments.test.js:452 | PASS |
| TC-19 | ต้อนรับ: รับเงิน Check-in/out | บันทึกรับเงินเต็มจำนวน กดซ้ำได้ผลเดิม | api/integration/payments.test.js:493 | PASS |
| TC-20 | บัญชี: สรุปการเงิน | ดูสรุปรายรับ นับเฉพาะเงินที่ยืนยันแล้ว | api/integration/payments.test.js:553 | PASS |
| TC-21 | ลูกค้า: ห้องพัก | เปิดหน้าห้องพัก ข้อมูลมาจาก MySQL | api/integration/rooms.test.js:21 | PASS |
| TC-22 | ลูกค้า: ห้องพัก | ค้นห้องว่างตามวัน หักห้องที่ถูกจอง/ปิดซ่อม | api/integration/rooms.test.js:62 | PASS |
| TC-23 | ต้อนรับ: สถานะห้อง | เปลี่ยนสถานะห้อง ถ้ามีคนแก้ก่อนต้องถูกปฏิเสธ | api/integration/rooms.test.js:152 | PASS |
| TC-24 | Superadmin: จัดการห้อง | เพิ่ม/แก้ไข/ลบประเภทห้อง และห้อง | api/integration/rooms.test.js:297 | PASS |
| TC-25 | แม่บ้าน: ทำความสะอาด | กดทำความสะอาดเสร็จ ห้องที่ปิดซ่อมยังไม่เปิด | api/integration/room-operations.test.js:23 | PASS |
| TC-26 | แม่บ้าน: แจ้งความเสียหาย | แจ้งความเสียหายพร้อมรูป รูปเปิดได้เฉพาะผู้มีสิทธิ์ | api/integration/room-operations.test.js:47 | PASS |
| TC-27 | แม่บ้าน: ปิดห้อง | สองคนปิดห้องพร้อมกัน ผู้ชนะ 1 คน | api/integration/room-operations.test.js:73 | PASS |
| TC-28 | ต้อนรับ: จัดห้อง | จัดห้องให้ใบจอง ตรวจสิทธิ์ ประเภทห้อง วันทับ | api/integration/stays.test.js:22 | FAIL |
| TC-29 | ต้อนรับ: Check-in | กด Check-in ต้องจัดห้องครบ / No-show | api/integration/stays.test.js:79 | PASS |
| TC-30 | ต้อนรับ: Check-out | กด Check-out ถ้าค้างชำระต้องถูกปฏิเสธ | api/integration/stays.test.js:170 | PASS |
| TC-31 | ลูกค้า: สิ่งอำนวยความสะดวก | เปิดหน้าบริการ ไม่มีทัวร์ปนมา | api/integration/services.test.js:22 | PASS |
| TC-32 | ลูกค้า: สิ่งอำนวยความสะดวก | เพิ่ม/ยกเลิกบริการในใบจอง | api/integration/services.test.js:36 | PASS |
| TC-33 | ลูกค้า: สิ่งอำนวยความสะดวก | จองรอบสระ/ฟิตเนส/ซาวน่า | api/integration/services.test.js:75 | PASS |
| TC-34 | ลูกค้า: สิ่งอำนวยความสะดวก | จองที่นั่งสุดท้ายพร้อมกัน ไม่เกินความจุ | api/integration/services.test.js:161 | PASS |
| TC-35 | ต้อนรับ: เพิ่มบริการหลัง Check-in | ต้อนรับเพิ่มบริการ คิดเงินตอน Check-out | api/integration/services.test.js:196 | PASS |
| TC-36 | ลูกค้า: ทัวร์ | จองทัวร์เดี่ยว ยกเลิกแล้วยอดไม่เปลี่ยน | api/integration/tours.test.js:20 | PASS |
| TC-37 | ลูกค้า: ทัวร์ | จองทัวร์ทั้งกลุ่มในรอบที่สร้างอัตโนมัติ | api/integration/tours.test.js:56 | FAIL |
| TC-38 | ลูกค้า: ทัวร์ | ที่นั่งไม่พอ ต้องไม่บันทึกครึ่งๆ กลางๆ | api/integration/tours.test.js:113 | PASS |
| TC-39 | ลูกค้า: ทัวร์ | จองที่นั่งทัวร์สุดท้ายพร้อมกัน ได้คนเดียว | api/integration/tours.test.js:133 | PASS |
| TC-40 | ฝ่ายบริหาร: โปรโมชัน | สร้าง/แก้โปรโมชัน ต้อนรับทำไม่ได้ | api/integration/promotions.test.js:21 | PASS |
| TC-41 | ลูกค้า: สถานที่ท่องเที่ยว | เปิดหน้าสถานที่ท่องเที่ยว / พนักงานแก้ไข | api/integration/promotions.test.js:47 | PASS |
| TC-42 | บัญชี: คืนเงิน | ขอคืนเงิน จ่ายคืนได้ครั้งเดียว | api/integration/refunds.test.js:20 | PASS |
| TC-43 | ฝ่ายบริหาร: คืนเงิน | ปฏิเสธคืนเงินแล้ว จ่ายคืนไม่ได้ | api/integration/refunds.test.js:50 | PASS |
| TC-44 | ลูกค้า: รีวิว | รีวิวหลัง Check-out ได้ครั้งเดียว / Superadmin ซ่อน | api/integration/collaboration.test.js:20 | PASS |
| TC-45 | ลูกค้า: แชท | เปิดแชท เห็นเฉพาะข้อความของตัวเอง | api/integration/collaboration.test.js:42 | PASS |
| TC-46 | Superadmin: จัดการพนักงาน | เพิ่ม/แก้พนักงาน และดู Audit | api/integration/collaboration.test.js:64 | PASS |
| TC-47 | ระบบ: ฐานข้อมูล | preflight และ reset ฐานข้อมูลทดสอบ | api/integration/database.test.js:25 | PASS |
