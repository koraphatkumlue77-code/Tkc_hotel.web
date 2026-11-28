# Room Gallery (Lightbox) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ให้ลูกค้าที่เลือกห้องแล้วกดดูรูปห้อง 5 รูปแบบเต็มจอได้จากหน้าต่างจอง โดยฟอร์มจองไม่ยาวขึ้น

**Architecture:** เพิ่มฟิลด์ `images` (array 5 path) ใน `roomPresentationById` ของ `script.js` แล้วหุ้มรูปย่อเดิมในหน้าต่างจองด้วย `<button>` ที่เปิด `<dialog id="room-gallery-dialog">` ซ้อนทับ dialog จองที่เปิดอยู่ (เบราว์เซอร์รองรับ modal dialog ซ้อนกันผ่าน top layer และ Esc ปิดเฉพาะตัวบนสุด) ตรรกะทั้งหมดเป็น vanilla JS ในไฟล์เดิม ไม่เพิ่มไฟล์ JS ใหม่และไม่มีไลบรารีภายนอก

**Tech Stack:** HTML + CSS + vanilla JS (ES modules ไม่ใช้), `node --test` สำหรับเทสฝั่ง Node

**Spec:** `docs/superpowers/specs/2026-11-28-room-gallery-design.md`

## Global Constraints

- ห้ามใช้ไลบรารีหรือ asset จาก CDN เว็บต้องทำงานครบตอนไม่มีอินเทอร์เน็ต
- ข้อความภาษาไทยที่เพิ่มใหม่ทุกข้อความต้องมีคู่คำแปลใน `i18n.js` ใน object `DICT`
- ห้ามเพิ่มคีย์ใน `DICT` ที่ **ขึ้นต้นด้วยตัวเลข** เพราะ regex ของ i18n จะไปแมตช์กลางตัวเลขอื่น (บั๊กที่เพิ่งแก้ไปเมื่อ 2026-11-28)
- รูปทั้งหมดอ้างด้วย path สัมพัทธ์ `assets/rooms/...` เท่านั้น ห้าม absolute path หรือ URL ภายนอก
- `#booking-dialog` กว้าง `min(620px, 94vw)` ความสูงฟอร์มห้ามเพิ่ม
- โปรเจกต์นี้ **ไม่มี test runner ฝั่งหน้าเว็บ** (`npm test` รันเฉพาะเทส API ด้วย `node --test`) การเพิ่ม runner อยู่นอกขอบเขตงานนี้ ขั้นตรวจสอบของ Task 2 และ 3 จึงเป็นการเปิดเบราว์เซอร์ดูจริงพร้อมผลที่คาดหวังแบบชี้ชัด

## Review Focus

- กด Esc ตอนแกลเลอรีเปิด ต้องปิดเฉพาะแกลเลอรี หน้าต่างจองและข้อมูลที่กรอกไว้ต้องอยู่ครบ — ครอบคลุมใน Task 3 ขั้นตอนตรวจสอบข้อ 3
- ห้องที่ไม่มีใน `roomPresentationById` จะตกไปใช้ object fallback ถ้า fallback ไม่มี `images` โค้ดจะพังตอนอ่าน `.length` — ครอบคลุมใน Task 1 (เทส) และ Task 3 (ปุ่มต้องซ่อนเมื่อมีรูปน้อยกว่า 2)
- เปลี่ยน dropdown ประเภทห้องแล้วรูปย่อ ป้ายจำนวนรูป และรูปในแกลเลอรีต้องเปลี่ยนตาม — ครอบคลุมใน Task 3 ขั้นตรวจสอบข้อ 4
- สลับภาษาเป็น EN แล้วข้อความใหม่ต้องเป็นอังกฤษทั้งหมด ไม่ค้างเป็นไทย — ครอบคลุมใน Task 3 ขั้นตรวจสอบข้อ 5
- กดลูกศรที่รูปแรกหรือรูปสุดท้ายต้องวนกลับ ไม่ error และ index ต้องไม่หลุดขอบ array — ครอบคลุมใน Task 3 ขั้นตรวจสอบข้อ 2

---

### Task 1: ข้อมูลรูป 5 รูปต่อห้อง และเทสว่าไฟล์มีอยู่จริง

**Files:**
- Modify: `script.js:455-460` (`roomPresentationById`) และ `script.js:545-549` (object fallback)
- Test: `api/test/room-assets.test.js` (สร้างใหม่)

**Interfaces:**
- Consumes: ไฟล์รูปที่มีอยู่แล้วใน `assets/rooms/{standard,deluxe,superior,family}-{1..5}.jpg`
- Produces: ทุก entry ใน `roomPresentationById` มีฟิลด์ `images: string[]` ยาว 5 และ `image` ยังคงอยู่ มีค่าเท่ากับ `images[0]` (การ์ดห้องในหน้าค้นหายังใช้ `room.image` เหมือนเดิม ห้ามแก้)

- [ ] **Step 1: เขียนเทสที่ยังไม่ผ่าน**

สร้าง `api/test/room-assets.test.js` อ่าน `script.js` ที่ repository root ดึง path ทุกตัวที่ตรง `assets/rooms/[a-z0-9-]+\.jpg` แล้ว assert

```js
test('ทุกรูปห้องที่อ้างใน script.js มีไฟล์อยู่จริง', () => { /* fs.existsSync ทุก path */ });
test('ห้องทั้ง 4 ประเภทมีรูปครบ 5 รูป', () => { /* นับ path ต่อ prefix ห้อง ต้องได้ 5 */ });
```

- [ ] **Step 2: รันเทสให้เห็นว่าไม่ผ่าน**

Run: `cd api && node --test test/room-assets.test.js`
Expected: FAIL — เทสข้อสองไม่ผ่าน เพราะตอนนี้แต่ละห้องมี path เดียว

- [ ] **Step 3: เพิ่มฟิลด์ `images` ใน `roomPresentationById`**

แต่ละ id ใส่ array 5 path เรียง `-1` ถึง `-5` (1 เตียง, 2 ห้องกว้าง, 3 ห้องน้ำ, 4 วิว, 5 โต๊ะ) โดย id 1=standard, 2=deluxe, 3=superior, 4=family และให้ `image` เท่ากับสมาชิกตัวแรก
ใน object fallback ที่ `script.js:545-549` ใส่ `images: []` เพิ่มด้วย เพื่อให้โค้ดที่อ่าน `.length` ไม่พังกับห้องที่ไม่รู้จัก

- [ ] **Step 4: รันเทสให้ผ่าน**

Run: `cd api && node --test test/room-assets.test.js`
Expected: PASS ทั้งสองเทส

- [ ] **Step 5: รันเทสเดิมทั้งหมดกันของพัง**

Run: `cd api && npm test`
Expected: ไม่มีเทสที่เคยผ่านแล้วกลับมาไม่ผ่าน

- [ ] **Step 6: Commit**

```bash
git add script.js api/test/room-assets.test.js
git commit -m "feat: เพิ่มรายการรูป 5 รูปต่อประเภทห้อง พร้อมเทสตรวจไฟล์รูป"
```

---

### Task 2: ป้ายกดดูรูป และโครงหน้าต่างแกลเลอรี (markup, CSS, คำแปล)

**Files:**
- Modify: `index.html:758-760` (กล่อง `.room-preview-box`) และเพิ่ม `<dialog>` ใหม่ก่อน `</body>`
- Modify: `style.css` ต่อท้ายบรรทัด 1727 (`.room-preview-img`)
- Modify: `i18n.js` เพิ่มคีย์ใน `DICT`

**Interfaces:**
- Produces: id ที่ Task 3 จะใช้ — ปุ่มเปิด `#modal-room-gallery-trigger`, dialog `#room-gallery-dialog`, รูปใหญ่ `#gallery-image`, ปุ่ม `#gallery-prev` `#gallery-next` `#gallery-close`, ตัวนับ `#gallery-counter`, แถวจุด `#gallery-dots`, ป้ายจำนวนรูปบนรูปย่อ `#gallery-trigger-label`

- [ ] **Step 1: แก้ markup กล่องรูปย่อ**

หุ้ม `<img id="modal-room-img">` เดิมด้วย `<button type="button" id="modal-room-gallery-trigger">` (ห้ามเปลี่ยน id, class หรือขนาดของ `<img>` เพราะ `script.js:846` ยังเซ็ต `.src` ผ่าน id เดิม) ข้างในปุ่มใส่ `<span id="gallery-trigger-label">` ข้อความ `ดูรูปห้อง 5 รูป`

- [ ] **Step 2: เพิ่ม dialog แกลเลอรี**

เพิ่ม `<dialog id="room-gallery-dialog">` เป็น dialog ตัวสุดท้ายในหน้า ประกอบด้วยรูปใหญ่ ปุ่มก่อนหน้า/ถัดไป ปุ่มปิด ตัวนับ และ container ของจุด ตาม id ใน Interfaces
`aria-label` ของปุ่มใช้ข้อความไทย: `รูปก่อนหน้า`, `รูปถัดไป`, `ปิดแกลเลอรี`

- [ ] **Step 3: เพิ่ม CSS**

`#modal-room-gallery-trigger` เป็น `position: relative` ไม่มี border/background ของปุ่มเริ่มต้น และต้องมี `:focus-visible` ที่มองเห็นได้
`#gallery-trigger-label` วางทับมุมล่างของรูปย่อ พื้นโปร่งแสงเข้ม ตัวอักษรขาว ขนาดเล็ก
`#room-gallery-dialog` เปิดแบบเต็มจอ `width: 100vw; height: 100vh; max-width: none; max-height: none` พื้นหลังเข้ม `::backdrop` ทึบ
`#gallery-image` `max-width: 92vw; max-height: 76vh; object-fit: contain` เพื่อไม่ให้รูปถูกครอป
ปุ่มซ้าย/ขวาวางกลางแนวตั้ง ขนาดแตะได้อย่างน้อย 44×44 px
จุดที่เป็นรูปปัจจุบันใช้ class `is-active`

- [ ] **Step 4: เพิ่มคำแปลใน `i18n.js`**

เพิ่มใน `DICT`: `'ดูรูปห้อง 5 รูป'`, `'รูปก่อนหน้า'`, `'รูปถัดไป'`, `'ปิดแกลเลอรี'`
ตรวจว่าไม่มีคีย์ใดขึ้นต้นด้วยตัวเลข ตาม Global Constraints

- [ ] **Step 5: ตรวจสอบในเบราว์เซอร์**

เปิดหน้าเว็บ ค้นห้อง กด `จองห้องนี้`
Expected: กล่องรูปด้านบนหน้าตาเหมือนเดิมทุกอย่าง มีป้าย `ดูรูปห้อง 5 รูป` ทับมุมล่างของรูปย่อ และความสูงของฟอร์มจองเท่าเดิม (เทียบกับ git stash ได้ถ้าไม่แน่ใจ)
กดปุ่มแล้วยังไม่มีอะไรเกิดขึ้น (ตรรกะอยู่ Task 3) — ถือว่าถูกต้อง

- [ ] **Step 6: Commit**

```bash
git add index.html style.css i18n.js
git commit -m "feat: เพิ่มป้ายกดดูรูปและโครงหน้าต่างแกลเลอรีรูปห้อง"
```

---

### Task 3: ตรรกะแกลเลอรี เปิด ปิด เลื่อน และผูกกับห้องที่เลือก

**Files:**
- Modify: `script.js` เพิ่มฟังก์ชันใหม่ใกล้ `renderBookingRooms` (บรรทัด 828) และเพิ่มการอัปเดตปุ่มใน `renderBookingRooms` ที่บรรทัด 844-848

**Interfaces:**
- Consumes: `roomPresentationById[].images` จาก Task 1 และ id ทั้งหมดจาก Task 2
- Produces: `openRoomGallery(room)` และ `showGallerySlide(index)` ไม่มีส่วนอื่นของระบบเรียกใช้

- [ ] **Step 1: ผูกรูปและป้ายเข้ากับห้องแถวแรก**

ใน `renderBookingRooms` ตรงที่เซ็ต `#modal-room-img` อยู่แล้ว เพิ่มการซ่อนปุ่ม `#modal-room-gallery-trigger` (ใช้ `hidden`) เมื่อห้องมีรูปน้อยกว่า 2 รูป
**ห้ามเขียนทับข้อความใน `#gallery-trigger-label` ด้วย JS** ปล่อยให้เป็นข้อความคงที่จาก `index.html` เพราะ i18n แปลด้วยการจับคู่ข้อความทั้งก้อน ถ้าประกอบข้อความจากตัวเลขตอนรัน คำแปลจะไม่แมตช์ เทสใน Task 1 บังคับให้ทุกห้องมี 5 รูปอยู่แล้ว ข้อความคงที่จึงตรงเสมอ

- [ ] **Step 2: เขียน `showGallerySlide(index: number): void`**

รับ index ที่อาจติดลบหรือเกินขอบ แล้ว**วน**ด้วย modulo ให้อยู่ในช่วงเสมอ อัปเดต `#gallery-image` (`src` และ `alt`), `#gallery-counter` เป็นรูปแบบ `n / total`, และ class `is-active` ของจุด

- [ ] **Step 3: เขียน `openRoomGallery(room): void`**

สร้างจุดตามจำนวนรูปของห้องนั้น เก็บ list รูปและ index ปัจจุบันไว้ในตัวแปรระดับโมดูล เรียก `showGallerySlide(0)` แล้ว `showModal()`

- [ ] **Step 4: ผูก event**

คลิก `#modal-room-gallery-trigger` เปิดแกลเลอรีของห้องแถวแรก
`#gallery-prev` / `#gallery-next` เลื่อน -1 / +1
`#gallery-close` ปิด
`keydown` บน dialog: ArrowLeft / ArrowRight เลื่อน (Esc ปล่อยให้เป็นพฤติกรรมมาตรฐานของ `<dialog>`)
`touchstart` / `touchend` บน `#gallery-image` ปัดแนวนอนเกิน 40 px เลื่อนรูป
คลิกจุดกระโดดไปรูปนั้น

- [ ] **Step 5: ตรวจสอบในเบราว์เซอร์**

1. กดป้าย → แกลเลอรีเปิดเต็มจอ รูปแรกคือรูปเตียงของห้องที่เลือก ตัวนับขึ้น `1 / 5`
2. กดถัดไปรัว ๆ เกิน 5 ครั้ง → วนกลับมารูปที่ 1 ไม่มี error ใน console และกดก่อนหน้าที่รูปแรกไปรูปที่ 5
3. กด Esc → แกลเลอรีปิด **หน้าต่างจองยังเปิดอยู่** วันที่และห้องที่กรอกไว้ยังอยู่ครบ
4. เปลี่ยน dropdown ประเภทห้องแถวแรกเป็นห้องอื่น → รูปย่อเปลี่ยน เปิดแกลเลอรีแล้วได้รูปของห้องใหม่
5. สลับภาษาเป็น EN → ป้ายบนรูปย่อและ `aria-label` ของปุ่มทั้งสามเป็นภาษาอังกฤษ ไม่มีคำไทยค้าง (ตัวนับเป็น `n / 5` ไม่มีคำ ไม่ต้องแปล)
6. ลองด้วยคีย์บอร์ดอย่างเดียว (Tab ไปที่ป้าย Enter เปิด ลูกศรเลื่อน Esc ปิด) → ทำได้ครบและเห็น focus ชัด

- [ ] **Step 6: รันเทสฝั่ง API กันของพัง**

Run: `cd api && npm test`
Expected: ผลเท่าเดิมกับก่อนเริ่ม Task 3

- [ ] **Step 7: Commit**

```bash
git add script.js
git commit -m "feat: ตรรกะแกลเลอรีรูปห้องในหน้าต่างจอง"
```
