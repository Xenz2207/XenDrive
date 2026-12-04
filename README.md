# XenDrive v2 — Personal Cloud Server Package (Rust + phai-sql + React PWA + Android APK)

ระบบคลาวด์ส่วนตัวสไตล์ Google Drive + Google Photos ที่สามารถนำ **แพ็กเกจตัวติดตั้ง Server** ไปเปิดรันบนคอมพิวเตอร์เครื่องไหนก็ได้ พร้อมจัดสรรพื้นที่บนฮาร์ดดิสก์เป็นฐานข้อมูลเข้ารหัส **AES-256 (`phai-sql`)** แยกบัญชีผู้ใช้และโควต้าพื้นที่รายคนชัดเจน

---

## โครงสร้างโปรเจกต์

| โฟลเดอร์ | รายละเอียด |
|---|---|
| `server/` | Backend เขียนด้วย **Rust (Axum + Tokio)** + ฐานข้อมูล **[phai-sql](https://github.com/kirati-ai/phai-sql)** (`.phdb` เข้ารหัส AES-256, รองรับ `COLLATE THAI`), อ่านวัน-เวลาถ่ายจริงจาก EXIF/MP4, สตรีมไฟล์และ ZIP |
| `web/` | Frontend ใหม่ (**Vite + React + TypeScript**) พร้อม Deploy ขึ้น **Vercel**, **Cloudflare Pages**, ใช้งานเป็น **iPhone PWA**, และฝังรันในตัว Server เอง |
| `android/` | ซอร์สโค้ดแอป Android (`com.xendrive.app`) พร้อมระบบ **Wi-Fi Auto-Backup** พื้นหลัง (`JobScheduler`) และ build เป็น `XenDrive.apk` |
| `installer/` | สคริปต์สร้างแพ็กเกจตัวติดตั้งพกพา `XenDrive-Server-Windows-x64.zip` (มี `xendrive-server.exe` ตัวเดียว ไม่ต้องลง Node.js หรือ Rust บนเครื่องปลายทาง) |

---

## 1. การติดตั้งและรัน Server บนคอมเครื่องใดก็ได้

1. แตกไฟล์ `installer/dist/XenDrive-Server-Windows-x64.zip` ไปวางบนคอมที่ต้องการทำเป็นเครื่องเซิร์ฟเวอร์
2. ดับเบิลคลิก **`install-and-run.bat`** (หรือรัน `install-autostart.bat` เพื่อให้เปิดพร้อม Windows อัตโนมัติ)
3. หน้าเว็บ **Setup Wizard** จะเปิดขึ้นที่ `http://localhost:8080`:
   - เลือก **ฮาร์ดดิสก์ / โฟลเดอร์** บนเครื่องนั้นสำหรับเก็บฐานข้อมูล `.phdb` และไฟล์ผู้ใช้
   - ตั้งบัญชี **Admin** (Username + Password)
   - (ทางเลือก) เปิดโหมด **Dual-Layer Backup** สำรองฐานข้อมูลและไฟล์ไปยังไดรฟ์สำรองอีกลูก
4. ล็อกอินด้วยบัญชี Admin → เมนู **ผู้ดูแลระบบ** เพื่อสร้างบัญชีผู้ใช้แยกคนและจัดสรรพื้นที่ (Quota เช่น `50 GB`, `200 GB`, หรือไม่จำกัด)

---

## 2. ลิงก์ออนไลน์ที่ Deploy แล้ว & ระบบเชื่อมต่ออัตโนมัติ (Auto-Discovery)

- **GitHub Repository**: https://github.com/Xenz2207/XenDrive
- **Vercel Production**: https://web-bay-gamma-53.vercel.app
- **Cloudflare Pages**: https://master.xendrive-cloud.pages.dev
- **Cloudflare Discovery Worker**: https://xendrive-discovery.xenz-wora.workers.dev

> **ทำงานอย่างไร?** เมื่อนำแพ็กเกจตัวติดตั้ง (`XenDrive-Server-Windows-x64.zip`) ไปเปิดรันบนคอมเครื่องใดก็ตามด้วย `install-and-run.bat` ตัวแพ็กเกจจะเปิด `cloudflared.exe` (ที่ฝังมาในแพ็กเกจแล้ว) พร้อมส่ง Heartbeat URL ไปยัง Discovery Worker ทุก 60 วินาที ทำให้หน้าเว็บ Vercel, Cloudflare Pages และ iPhone PWA เชื่อมต่อกับคอมเครื่องที่รันแพ็กเกจอยู่ได้เสมอโดยอัตโนมัติ!

---

## 3. การ Deploy Frontend เอง (Vercel / Cloudflare Pages / PWA / APK)

- **Vercel**: นำเข้าโฟลเดอร์ `web/` (มี `vercel.json` ตั้งค่า SPA rewrite ให้แล้ว) → Build command: `npm run build` → Output: `dist`
- **Cloudflare Pages**: นำเข้าโฟลเดอร์ `web/` (มี `public/_redirects` ให้แล้ว) → Build command: `npm run build` → Output: `dist`
  - เมื่อเข้าเว็บจาก Vercel/Cloudflare ให้กด **"เปลี่ยน URL เซิร์ฟเวอร์"** ที่หน้าล็อกอิน แล้วใส่ URL ของเครื่อง Server (เช่นโดเมนที่ผูกกับ **Cloudflare Tunnel**: `cloudflared tunnel --url http://localhost:8080`)
- **iPhone PWA**: เปิดเว็บด้วย Safari → แชร์ → **เพิ่มไปยังหน้าจอโฮม (Add to Home Screen)**
- **Android APK**: ติดตั้งไฟล์ `XenDrive.apk` (หรือโหลดจาก `/download/XenDrive.apk` บนตัว Server)

---

## 3. ฟีเจอร์หลัก

- **จัดหมวดหมู่ + ไทม์ไลน์วัน-เวลาสร้างจริง**: เลือกดูแบบ **ทั้งหมด (รวมตามวัน-เวลาที่ไฟล์ถูกสร้างจริง)** หรือแยกดูเฉพาะ **รูปภาพ / วิดีโอ / ไฟล์เอกสาร** (อ่านจาก EXIF กล้องและ MP4/MOV `mvhd` metadata)
- **ดาวน์โหลดข้อมูลลงเครื่อง (.zip)**: กดเมนู **ดาวน์โหลดลงเครื่อง** → เลือกโหลด **ทั้งหมด** หรือแยก **รูป / วิดีโอ / ไฟล์** และกำหนด **ช่วงวันที่ (ตั้งแต่วันที่ – ถึงวันที่)** พร้อมคำนวณจำนวนและขนาดไฟล์ก่อนดาวน์โหลด
- **สำรองข้อมูลอัตโนมัติเมื่อต่อ Wi-Fi**:
  - **Android APK**: ใช้ `JobScheduler` (`NETWORK_TYPE_UNMETERED`) อัปโหลดเฉพาะตอนต่อ Wi-Fi และกันซ้ำด้วย SHA-256
  - **iPhone / iPad**: มีหน้าคู่มือ Step-by-step ในเมนู **Wi-Fi ซิงค์ & iPhone** สำหรับผูกกับแอป **Shortcuts (คำสั่งลัด)** พร้อมปุ่มสร้างและคัดลอก Sync URL ในคลิกเดียว
