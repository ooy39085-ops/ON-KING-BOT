"use strict";
const RULES = [
  { pattern: /\brm\s+-rf\b|\bmkfs\b|\bdd\s+if=/i, risk: "critical", label: "คำสั่งลบหรือเขียนทับข้อมูล", advice: "อย่ารันบนเครื่องจริง ตรวจสอบ path และใช้ VM/Lab ที่ย้อนคืนได้เท่านั้น" },
  { pattern: /\b(curl|wget)\b.*\|\s*(sh|bash)|\b(Invoke-WebRequest|iwr)\b.*\|\s*(iex|Invoke-Expression)/i, risk: "high", label: "ดาวน์โหลดแล้วรันทันที", advice: "ตรวจสอบแหล่งที่มาและอ่านไฟล์ก่อนรัน หลีกเลี่ยงการ pipe เข้า shell โดยตรง" },
  { pattern: /\b(nmap|masscan)\b/i, risk: "high", label: "เครื่องมือสำรวจเครือข่าย", advice: "ใช้เฉพาะระบบที่คุณเป็นเจ้าของหรือได้รับอนุญาตอย่างชัดเจน" },
  { pattern: /\b(metasploit|msfconsole|sqlmap|hydra)\b/i, risk: "high", label: "เครื่องมือทดสอบการเจาะระบบ", advice: "ฝึกใน CTF หรือ Lab ที่แยกจากระบบจริงเท่านั้น" },
  { pattern: /\b(chmod\s+777|sudo\s+ su|sudo\s+-i)\b/i, risk: "medium", label: "การเปลี่ยนสิทธิ์ระดับสูง", advice: "ใช้สิทธิ์เท่าที่จำเป็นและตรวจสอบผลกระทบก่อนดำเนินการ" },
  { pattern: /\b(password|passwd|token|secret|api[_-]?key)\b/i, risk: "medium", label: "อาจเกี่ยวข้องกับข้อมูลรับรอง", advice: "ห้ามส่งรหัสผ่านหรือ token จริงลง Discord และควรเก็บใน Environment Variables" },
  { pattern: /\b(ping|ipconfig|ifconfig|whoami|pwd|ls|dir|Get-Process)\b/i, risk: "low", label: "คำสั่งตรวจสอบข้อมูลทั่วไป", advice: "โดยทั่วไปใช้เพื่อดูข้อมูลระบบ แต่ควรตรวจสอบบริบทและสิทธิ์ที่ใช้" }
];
function analyzeCommand(input) {
  const command = String(input || "").trim().slice(0, 500);
  if (!command) return { risk: "unknown", label: "ไม่มีคำสั่งให้วิเคราะห์", advice: "พิมพ์ !cyber analyze ตามด้วยคำสั่งที่ต้องการตรวจสอบ", matched: [] };
  const matched = RULES.filter(rule => rule.pattern.test(command));
  if (!matched.length) return {
    risk: "unknown", label: "ยังไม่พบรูปแบบที่รู้จัก",
    advice: "ผลนี้ไม่ใช่การรับรองว่าปลอดภัย อย่ารันคำสั่งที่ไม่เข้าใจ และทดลองใน Lab ก่อนเสมอ",
    matched: []
  };
  const rank = { low: 1, medium: 2, high: 3, critical: 4 };
  const risk = matched.reduce((highest, item) => rank[item.risk] > rank[highest] ? item.risk : highest, "low");
  return { risk, label: matched.map(item => item.label).join(" / "),
    advice: [...new Set(matched.map(item => item.advice))].join("\n"),
    matched: matched.map(item => item.label) };
}
module.exports = { analyzeCommand };
