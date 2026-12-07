# Deploy TKC Hotel ขึ้น Render — แผนลงมือ

> **สำหรับผู้ลงมือ:** ใช้ superpowers:executing-plans ทำทีละ task ช่องติ๊ก `- [ ]` ใช้ติดตามความคืบหน้า

**เป้าหมาย:** ได้ลิงก์สาธารณะหนึ่งลิงก์ที่ใช้ได้ทุก role ไว้แนบส่งอาจารย์ เผื่อติดตั้งบนเครื่องตัวเองแล้วติดปัญหา

**แนวทาง:** Render รันทั้งเว็บและ API จาก repo GitHub เดิม ฐานข้อมูลใช้ MariaDB ฟรีข้างนอก (คุยภาษาเดียวกับ MySQL ต่อผ่าน `mysql2` ได้โดยไม่แก้โค้ด) แก้โค้ดเท่าที่จำเป็นแบบอ่านค่าจาก environment เพื่อให้การติดตั้งบนเครื่องตาม README ยังทำงานเหมือนเดิมทุกขั้น

**Tech Stack:** Node 22 · Express · mysql2 · Render · MariaDB

**Spec:** เอกสารออกแบบในโปรเจกต์ `claude/deploy-render-design.md`

## ข้อกำหนดร่วมทุก task

- ห้ามเปลี่ยนพฤติกรรมตอนรันบนเครื่อง local — ค่าตั้งต้นของทุก environment variable ใหม่ต้องให้ผลเหมือนก่อนแก้
- ห้ามใส่รหัสผ่านหรือ connection string จริงลงใน git
- commit message ห้ามมีบรรทัดอ้างอิง Claude
- ไม่ push เอง เจ้าของโปรเจกต์ push เอง

## จุดที่ต้องระวังเป็นพิเศษ

1. **origin check หลัง proxy** — ทุก POST/PATCH/DELETE จะโดน 403 ถ้า `trust proxy` ไม่ถูกตั้ง นี่คือตัวบล็อกที่ใหญ่ที่สุด
2. **cookie `sameSite: strict` + `secure`** — ถ้า `AUTH_COOKIE_SECURE` ไม่เป็น true บน HTTPS เบราว์เซอร์จะไม่เก็บ cookie ล็อกอินค้าง
3. **ฐานข้อมูลเริ่มต้นว่าง** — `tkc_hotel_portable.sql` ใส่ให้แค่ Service, RoomType, Room, Employee ไม่มีลูกค้า ใบจอง หรือการชำระเงิน เจ้าของโปรเจกต์ตัดสินใจว่าจะเข้าไปสร้างข้อมูลตัวอย่างเองหลัง deploy จึงไม่ทำสคริปต์ seed
4. **ดิสก์ไม่ถาวร** — รูปสลิปที่อัปโหลดหายเมื่อเครื่องหลับ ข้อมูลในฐานข้อมูลไม่หาย
5. **Node version** — Render ต้องรู้เวอร์ชัน ไม่งั้นอาจ build ด้วยเวอร์ชันที่ syntax ไม่รองรับ

---

### Task 1: ให้ origin check ทำงานถูกหลัง proxy

**Files:**
- Modify: `api/app.js`
- Test: `api/test/security.test.js`

**Interfaces:**
- Produces: แอปที่ `request.protocol` อ่านค่าจาก `X-Forwarded-Proto` ได้

- [ ] **Step 1: เขียนเทสต์ที่ต้องแดงก่อน**

เพิ่มใน `api/test/security.test.js` ต่อจากเทสต์ `same-origin middleware rejects a mismatched browser Origin`:

```js
test("same-origin middleware trusts X-Forwarded-Proto behind a proxy", async () => {
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json());
  app.use(requireSameOrigin);
  app.post("/api/protected", (_request, response) => response.json({ ok: true }));
  app.use(apiErrorHandler);

  await withServer(app, async (baseUrl) => {
    const httpsOrigin = baseUrl.replace("http://", "https://");
    const forwarded = await fetch(`${baseUrl}/api/protected`, {
      method: "POST",
      headers: { Origin: httpsOrigin, "X-Forwarded-Proto": "https" }
    });
    assert.equal(forwarded.status, 200);
  });
});
```

- [ ] **Step 2: รันให้เห็นว่าแดง**

Run: `cd api && node --test test/security.test.js`
Expected: FAIL — เทสต์ใหม่ได้ 403 แทน 200

- [ ] **Step 3: ตั้ง trust proxy ใน `createApp` ที่ `api/app.js`**

เพิ่ม `app.set("trust proxy", 1);` หลังสร้าง express app ก่อน middleware ตัวอื่น

- [ ] **Step 4: รันให้เขียว และเทสต์เดิมต้องไม่พัง**

Run: `cd api && node --test test/security.test.js`
Expected: PASS ทุกตัว รวมเทสต์เดิมที่ยืนยันว่า origin ข้ามเว็บยังโดนปฏิเสธ

- [ ] **Step 5: commit**

```bash
git add api/app.js api/test/security.test.js
git commit -m "fix: ให้ตรวจ origin ถูกต้องเมื่อรันหลัง reverse proxy"
```

---

### Task 2: ให้ตั้งที่อยู่ที่เซิร์ฟเวอร์รับงานผ่าน environment

**Files:**
- Modify: `api/server.js`
- Modify: `api/config.js`
- Modify: `api/.env.example`
- Test: `api/test/health.test.js`

**Interfaces:**
- Consumes: `runtimeConfig(env)` จาก `api/config.js`
- Produces: `runtimeConfig` คืนค่า `host` เพิ่มอีกหนึ่งช่อง ค่าตั้งต้น `"127.0.0.1"`

- [ ] **Step 1: เขียนเทสต์ที่ต้องแดงก่อน**

เพิ่มใน `api/test/health.test.js`:

```js
test("runtimeConfig reads the listen host from the environment", () => {
  const base = { DB_HOST: "h", DB_USER: "u", DB_PASSWORD: "p", DB_NAME: "n", AUTH_SECRET: "x".repeat(32) };
  assert.equal(runtimeConfig({ ...base }).host, "127.0.0.1");
  assert.equal(runtimeConfig({ ...base, HOST: "0.0.0.0" }).host, "0.0.0.0");
});
```

นำเข้า `runtimeConfig` จาก `../config.js` ถ้ายังไม่ได้นำเข้า

- [ ] **Step 2: รันให้เห็นว่าแดง**

Run: `cd api && node --test test/health.test.js`
Expected: FAIL — `host` เป็น undefined

- [ ] **Step 3: เพิ่ม `host` ใน `runtimeConfig` ที่ `api/config.js`**

อ่านจาก `env.HOST` ถ้าไม่มีหรือเป็นค่าว่างให้เป็น `"127.0.0.1"` แล้วใส่ใน object ที่คืนกลับ

- [ ] **Step 4: ใช้ค่านั้นใน `api/server.js`**

เปลี่ยน `app.listen(config.port, "127.0.0.1", ...)` เป็น `app.listen(config.port, config.host, ...)`

- [ ] **Step 5: รันเทสต์ทั้งชุดให้เขียว**

Run: `cd api && npm test`
Expected: PASS ทุกไฟล์

- [ ] **Step 6: เพิ่ม `HOST` ลง `api/.env.example` พร้อมคอมเมนต์ว่าเว้นว่างไว้สำหรับเครื่อง local**

- [ ] **Step 7: commit**

```bash
git add api/server.js api/config.js api/.env.example api/test/health.test.js
git commit -m "feat: ตั้งที่อยู่ที่เซิร์ฟเวอร์รับงานผ่าน HOST ค่าตั้งต้นคงเดิม"
```

---

### Task 3: บอก Render ว่าใช้ Node เวอร์ชันไหน

**Files:**
- Modify: `api/package.json`

- [ ] **Step 1: เพิ่ม `engines` ใน `api/package.json`**

ใส่ `"engines": { "node": ">=22" }` ให้ตรงกับเวอร์ชันที่ใช้พัฒนา

- [ ] **Step 2: ยืนยันว่า npm ยังติดตั้งได้ปกติ**

Run: `cd api && npm ci --dry-run`
Expected: ไม่มี error เรื่อง engine

- [ ] **Step 3: commit**

```bash
git add api/package.json
git commit -m "chore: ระบุเวอร์ชัน Node ที่โปรเจกต์ต้องการ"
```

---

### Task 4: ขึ้น Render และตรวจของจริง

**ไม่มีการแก้โค้ด** ขั้นที่ต้องกดเองทำโดยเจ้าของโปรเจกต์

- [ ] **Step 1: เจ้าของโปรเจกต์ push โค้ดจาก Task 1–3 ขึ้น GitHub**

- [ ] **Step 2: เจ้าของโปรเจกต์สมัคร MariaDB ฟรี สร้างฐานข้อมูล 1 ตัว แล้วนำเข้า `database/tkc_hotel_portable.sql` ผ่านหน้า SQL console**

- [ ] **Step 3: เจ้าของโปรเจกต์สมัคร Render ด้วยบัญชี GitHub แล้วสร้าง Web Service จาก repo นี้**

ตั้ง Root Directory เป็น `api` · Build Command `npm ci` · Start Command `npm start`

- [ ] **Step 4: เจ้าของโปรเจกต์กรอก Environment ใน Render**

`HOST=0.0.0.0` · `AUTH_COOKIE_SECURE=true` · `AUTH_SECRET` ค่าสุ่มยาวอย่างน้อย 32 ตัว · `DB_HOST` `DB_PORT` `DB_USER` `DB_PASSWORD` `DB_NAME` ก็อปจากหน้าฐานข้อมูล (ไม่ส่งผ่านแชท)

- [ ] **Step 5: รอ deploy เสร็จแล้วเปิดลิงก์ ตรวจว่าหน้าแรกขึ้น**

- [ ] **Step 6: ตรวจของจริงบนลิงก์ ทีละ role**

ล็อกอินครบ 6 บัญชี · ลูกค้าสมัครและจองห้องใหม่ได้ · reception จัดห้องและ Check-in ใบที่เพิ่งจองได้ · superadmin เห็นห้องทั้งหมด · management เห็นรายงาน
(ฐานข้อมูลเริ่มต้นว่าง เจ้าของโปรเจกต์จะสร้างข้อมูลตัวอย่างเองภายหลัง จึงตรวจด้วยการจองใหม่สด ๆ)
ทุกปุ่มที่บันทึกข้อมูลต้องไม่ขึ้น 403 `ORIGIN_NOT_ALLOWED`

- [ ] **Step 7: ปล่อยทิ้งไว้ 20 นาทีแล้วเปิดลิงก์ใหม่**

ยืนยันว่าเครื่องตื่นกลับมาเองภายในประมาณหนึ่งนาที และข้อมูลที่สร้างไว้ยังอยู่ครบ

- [ ] **Step 8: ตรวจว่าการติดตั้งบนเครื่องยังทำงานเหมือนเดิม**

Run: `cd api && npm start` โดยไม่ตั้ง `HOST`
Expected: ยังขึ้น `http://localhost:3000` และใช้งานได้ตาม README ทุกขั้น
