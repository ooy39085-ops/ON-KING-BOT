"use strict";
const { analyzeCommand } = require("./command-analyzer");
const { isCyberAdmin } = require("./permission");

function formatHelp() {
  return [
    "👑 ON KING CYBERSECURITY",
    "!cyber help — ดูคำสั่ง",
    "!cyber analyze <คำสั่ง> — วิเคราะห์ความเสี่ยงโดยไม่รันคำสั่ง",
    "!cyber lab list — ดูรายการ Lab ที่บันทึกไว้",
    "!cyber lab add <ชื่อ> <เป้าหมาย> — เพิ่มเป้าหมาย Lab (แอดมินเท่านั้น)",
    "!cyber lab remove <รหัส> — ลบ Lab (แอดมินเท่านั้น)",
    "",
    "ระบบนี้เป็นเครื่องมือเรียนรู้และตรวจสอบข้อความเท่านั้น ไม่มีการรัน Shell หรือสแกนเครือข่ายจริง"
  ].join("\n");
}

function createSecurityEngine({ config, labs, audit }) {
  async function handle(message, parsed) {
    const action = parsed.action, args = parsed.args;
    const admin = isCyberAdmin(message.member, config);
    let response = "", result = "ok";

    if (action === "help") {
      response = formatHelp();
    } else if (action === "analyze") {
      const command = parsed.raw.slice("analyze".length).trim();
      const report = analyzeCommand(command);
      const labels = { low: "ต่ำ", medium: "ปานกลาง", high: "สูง", critical: "วิกฤต", unknown: "ไม่ทราบ" };
      response = [
        "🔎 ผลวิเคราะห์คำสั่ง",
        "ระดับความเสี่ยง: " + (labels[report.risk] || report.risk),
        "ลักษณะ: " + report.label,
        "คำแนะนำ: " + report.advice,
        "",
        "หมายเหตุ: เป็นการวิเคราะห์จากรูปแบบข้อความ ไม่ได้รันคำสั่งและไม่สามารถยืนยันความปลอดภัยได้ 100%"
      ].join("\n");
    } else if (action === "lab") {
      const sub = String(args[0] || "list").toLowerCase();
      if (sub === "list") {
        const items = labs.list();
        response = items.length
          ? "🧪 รายการ Lab ที่บันทึกไว้\n" + items.map(item => "• " + item.name + " — " + item.target + " (ID: " + item.id + ")").join("\n")
          : "ยังไม่มีรายการ Lab ครับ เพิ่มได้ด้วยคำสั่ง !cyber lab add <ชื่อ> <เป้าหมาย>";
      } else if (sub === "add") {
        if (!admin) {
          response = "คำสั่งนี้อนุญาตเฉพาะ Owner/Admin หรือสมาชิกที่มีสิทธิ์ Manage Server ครับ";
          result = "denied";
        } else if (args.length < 3) {
          response = "รูปแบบ: !cyber lab add <ชื่อ> <เป้าหมาย> เช่น !cyber lab add testbox 192.168.1.20";
          result = "invalid";
        } else {
          try {
            const item = labs.add(args.slice(1, -1).join(" "), args[args.length - 1], message.author.id);
            response = "เพิ่ม Lab " + item.name + " (" + item.target + ") เรียบร้อยครับ รหัส: " + item.id;
          } catch (error) {
            response = error.message;
            result = "rejected";
          }
        }
      } else if (sub === "remove") {
        if (!admin) {
          response = "คำสั่งนี้อนุญาตเฉพาะ Owner/Admin หรือสมาชิกที่มีสิทธิ์ Manage Server ครับ";
          result = "denied";
        } else if (!args[1]) {
          response = "รูปแบบ: !cyber lab remove <รหัส>";
          result = "invalid";
        } else {
          const removed = labs.remove(args[1]);
          response = removed ? "ลบรายการ Lab เรียบร้อยครับ" : "ไม่พบรหัส Lab นี้ครับ";
          result = removed ? "ok" : "not_found";
        }
      } else {
        response = "คำสั่ง Lab ไม่ถูกต้อง ใช้ !cyber help เพื่อดูวิธีใช้งานครับ";
        result = "invalid";
      }
    } else if (action === "status") {
      response = "🛡️ Cybersecurity พร้อมใช้งาน: Parser, Permission, Analyzer, Lab Manager และ Audit Log";
    } else {
      response = "ไม่รู้จักคำสั่งนี้ครับ ใช้ !cyber help เพื่อดูคำสั่งทั้งหมด";
      result = "unknown";
    }

    audit.record({ guildId: message.guildId, userId: message.author.id, action: action + (args[0] ? ":" + args[0] : ""), result });
    await message.reply({ content: response.slice(0, 1900), allowedMentions: { repliedUser: false, parse: [] } });
    return true;
  }
  return { handle };
}
module.exports = { createSecurityEngine };
