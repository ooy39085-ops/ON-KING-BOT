# ON KING AUDIT CENTER — การตั้งค่าห้องบันทึก

ระบบนี้เพิ่มการตั้งค่าปลายทางแยกตามประเภทต่อเซิร์ฟเวอร์ โดยตั้งค่าผ่าน Dashboard API (ต้องมีหน้า Dashboard เรียก API นี้)

## ห้องที่แนะนำให้สร้าง

| ประเภท | key | ห้องที่แนะนำ |
|---|---|---|
| เข้า / ออกจากห้องเสียง | `voiceJoinLeave` | `#audit-voice-join-leave` |
| ย้ายห้องเสียง / ผู้ดูแลย้ายหรือ Disconnect | `voiceMove` | `#audit-voice-move` |
| เปิด/ปิดไมค์และหูฟัง | `voiceStatus` | `#audit-voice-status` |
| เปิด/ปิดกล้องและแชร์หน้าจอ | `voiceMedia` | `#audit-voice-media` |
| ส่ง / แก้ไข / ลบข้อความ (เก็บเนื้อหาเต็มเมื่อเข้าถึงได้) | `chat` | `#audit-chat` |
| สร้าง / ลบ / เปลี่ยนชื่อ / ย้ายหมวดหมู่ห้อง | `channels` | `#audit-channels` |
| เปลี่ยนยศ / สิทธิ์ / ชื่อเล่น | `permissions` | `#audit-permissions` |

ชื่อห้องเป็นเพียงคำแนะนำ ผู้ดูแลเลือกห้องข้อความใดก็ได้แยกแต่ละรายการ และเลือกปิดรายการได้

## สิทธิ์ที่บอทต้องมีในห้องบันทึกทุกห้อง
- View Channel
- Send Messages
- Embed Links

เพื่อให้ระบุผู้ดูแลจาก Discord Audit Log ได้ ให้บอทมี View Audit Log ด้วย และเปิด Server Members Intent ใน Developer Portal ตามการตั้งค่า Gateway Intent ของบอท

## API
- `GET /api/audit-settings?guildId=GUILD_ID`
- `POST /api/audit-settings` พร้อม JSON `{ "guildId": "...", "settings": { "channels": { ... }, "enabled": { ... } } }`

API ตรวจสอบว่า channel อยู่ในเซิร์ฟเวอร์ที่เลือก เป็นห้องข้อความ และบอทส่ง Embed ได้ก่อนบันทึกค่า โดยอนุญาตเฉพาะผู้ใช้เว็บไซต์ที่มี Owner/Admin role ตามระบบเดิม

## ข้อจำกัด
Discord ไม่เปิดเผยผู้กระทำใน Gateway event ทุกชนิดเสมอไป เช่น การลบข้อความโดยผู้ดูแลหรือการเปลี่ยนแปลงบางประเภท หากไม่มี Audit Log ที่จับคู่ได้ ระบบจะแสดงว่าไม่ทราบผู้กระทำ ไม่เดาเอง ส่วนข้อความที่ไม่อยู่ในแคชอาจกู้เนื้อหาเดิมไม่ได้
