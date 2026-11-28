import { useState, useRef, useEffect, useCallback } from "react";
import { createClient } from "@supabase/supabase-js";
import bcrypt from "bcryptjs";
import "./App.css";

/*
 * ระบบจัดการคลังเอกสารโรงงาน (Factory Document Management System: FDMS)
 * เว็บแอปพลิเคชันจัดเก็บเอกสารและควบคุมการเข้าถึงตามบทบาทและโครงสร้างการบริหารงาน
 *
 * ฟังก์ชันตามขอบเขตโครงงาน (TOR)
 *   3.1  Authentication ............ LoginPage, handleLogin/handleLogout (รหัสผ่านเข้ารหัสด้วย bcrypt)
 *   3.2  User Management ........... UsersPage (เพิ่ม/แก้ไข/ลบ/เปิด-ปิดบัญชี)
 *   3.3  Role-Based Access Control . roles + permissions, AccessPage, ROUTES guard (Route Protection)
 *   3.4  Document Management ....... DocumentsPage (Metadata, Version, Review Date)
 *   3.5  Upload/Download ........... validateFile (.pdf .doc .docx .xls .xlsx, ไม่เกิน 10 MB), fileStore
 *   3.6  Document Search ........... DocumentsPage (ชื่อ รหัส หมวดหมู่ วันที่ สถานะ)
 *   3.7  Category Management ....... CategoriesPage
 *   3.8  Review Date Notification .. syncNotifications, NotificationBell, DashboardPage
 *   3.9  Activity Log .............. createLog/addLogs, LogsPage (ใคร ทำอะไร ที่ไหน เมื่อไหร่)
 *   3.10 Reporting ................. ReportsPage (ส่งออก PDF และ Microsoft Excel)
 *   4.1.4 Backup and Recovery ...... SettingsPage (สำรอง/กู้คืน + สำรองอัตโนมัติ)
 *   4.2  Database Design ........... users, roles, permissions, categories, documents,
 *                                    activityLogs, notifications (ดู createSeedDb)
 */

// ---------------------------------------------------------------------------
// ค่าคงที่ของระบบ
// ---------------------------------------------------------------------------

const DB_VERSION = 2;
const STORAGE_KEY = "fdms-db-v1";
const SESSION_KEY = "fdms-session";
const AUTO_BACKUP_KEY = "fdms-auto-backups";
const MAX_AUTO_BACKUPS = 5;
const MAX_LOGS = 5000;
const PAGE_SIZE = 50;

// ข้อจำกัดของระบบ (System Constraints)
// ประเภทไฟล์ที่อัปโหลดได้ในทุกขั้นตอนของ Flow เอกสาร (เพิ่มเอกสาร / อัปโหลดเวอร์ชันใหม่ / นำเข้าหลายไฟล์)
// mime ใช้ตอนส่งไฟล์ขึ้น Storage เพราะเบราว์เซอร์บางตัวไม่ระบุชนิดของไฟล์ .doc/.xls มาให้
const FILE_TYPES = {
  pdf: { label: "PDF", mime: "application/pdf", preview: true },
  doc: { label: "Word 97-2003", mime: "application/msword" },
  docx: { label: "Word", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  xls: { label: "Excel 97-2003", mime: "application/vnd.ms-excel" },
  xlsx: { label: "Excel", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
};
const ALLOWED_EXTENSIONS = Object.keys(FILE_TYPES);
const ACCEPT_ATTR = ALLOWED_EXTENSIONS.map((x) => "." + x).join(",");
const MAX_FILE_SIZE = 10 * 1024 * 1024;
const MAX_FILE_SIZE_LABEL = "10 MB";

const DEPARTMENTS = [
  "ฝ่ายบริหาร",
  "ฝ่ายบัญชีและการเงิน",
  "ฝ่ายผลิต",
  "ฝ่ายวิจัยและพัฒนา (R&D)",
  "ฝ่ายควบคุมคุณภาพ (QC)",
  "ฝ่ายจัดซื้อ",
  "ฝ่ายทรัพยากรบุคคล",
];

// ระดับสิทธิ์การเข้าถึงเอกสารในแต่ละหมวดหมู่
const ACCESS_LEVELS = {
  none: { label: "ไม่มีสิทธิ์", desc: "มองไม่เห็นหมวดหมู่นี้", badge: "secondary", icon: "bi-slash-circle", rank: 0 },
  // ระดับของผู้ดูแลระบบเท่านั้น (ไม่มีให้เลือกกำหนดให้คนอื่น): เห็นรายการและ Metadata แต่เปิดเนื้อหาไฟล์ไม่ได้
  meta: { label: "ดูข้อมูลเอกสารเท่านั้น", desc: "เห็นรายการและรายละเอียดเอกสาร แต่เปิดดูเนื้อหาไฟล์ไม่ได้", badge: "secondary", icon: "bi-card-list", rank: 1, adminOnly: true },
  read: { label: "อ่านอย่างเดียว", desc: "ค้นหาและเปิดดูเอกสารได้", badge: "primary", icon: "bi-eye", rank: 2 },
  download: { label: "ดาวน์โหลดได้", desc: "เปิดดูและดาวน์โหลดได้", badge: "success", icon: "bi-download", rank: 3 },
  edit: { label: "อัปโหลด/แก้ไขได้", desc: "เปิดดู ดาวน์โหลด อัปโหลด และแก้ไขได้ (พนักงานต้องส่งให้หัวหน้าอนุมัติ)", badge: "warning", icon: "bi-pencil-square", rank: 4 },
};
// ระดับที่เลือกกำหนดให้ตำแหน่ง/บุคคลได้
const ASSIGNABLE_LEVELS = Object.entries(ACCESS_LEVELS).filter(([, cfg]) => !cfg.adminOnly);

// สถานะการอนุมัติของเอกสารและของแต่ละเวอร์ชัน (ข้อมูลเก่าที่ไม่มีสถานะ = อนุมัติแล้ว)
const APPROVAL_STATUS = {
  pending: { label: "รออนุมัติ", badge: "warning", icon: "bi-hourglass-split" },
  approved: { label: "อนุมัติแล้ว", badge: "success", icon: "bi-check-circle" },
  rejected: { label: "ไม่อนุมัติ", badge: "danger", icon: "bi-x-circle" },
  archived: { label: "เก็บถาวร", badge: "secondary", icon: "bi-archive" },
};

// สิทธิ์การใช้งานฟังก์ชันของระบบ (ตาราง Permissions)
const SYSTEM_PERMISSIONS = [
  { key: "dashboard.view", label: "ดูแดชบอร์ดและการแจ้งเตือน" },
  { key: "documents.view", label: "ค้นหา/เปิดดูเอกสาร (ตามสิทธิ์หมวดหมู่)" },
  { key: "documents.submit", label: "อัปโหลด/แก้ไขเอกสาร แล้วส่งให้หัวหน้าอนุมัติ" },
  { key: "documents.approve", label: "อนุมัติ/ไม่อนุมัติ เก็บถาวรเอกสาร และอนุมัติสิทธิ์หมวดหมู่ของแผนก (หัวหน้า)" },
  { key: "users.approve", label: "อนุมัติการแต่งตั้งหัวหน้า/ผู้บริหาร/ผู้ดูแลระบบ (ผู้บริหาร)" },
  { key: "categories.manage", label: "จัดการหมวดหมู่เอกสาร" },
  { key: "users.manage", label: "จัดการข้อมูลผู้ใช้งาน (เพิ่มทีละคน / นำเข้าจากไฟล์)" },
  { key: "positions.manage", label: "จัดการตำแหน่ง ย้ายตำแหน่ง และดูแฟ้มข้อมูล" },
  { key: "departments.manage", label: "ขอสร้างแผนกใหม่ (ต้องให้ผู้บริหารอนุมัติ)" },
  { key: "access.manage", label: "กำหนดบทบาทและสิทธิ์การเข้าถึง" },
  { key: "logs.view", label: "ดูประวัติการใช้งาน (Activity Log)" },
  { key: "reports.view", label: "ดูและส่งออกรายงาน" },
  { key: "settings.manage", label: "ตั้งค่าการแจ้งเตือนและสำรอง/กู้คืนข้อมูล" },
];

// ค่าเริ่มต้นของสิทธิ์ Flow เอกสารตามบทบาทจริง: พนักงานทำงานเอง → หัวหน้าอนุมัติ
const WORKFLOW_DEFAULTS = {
  executive: ["documents.approve", "users.approve"],
  manager: ["documents.submit", "documents.approve"],
  operator: ["documents.submit"],
};

// สิทธิ์อนุมัติผูกกับบทบาทจริงแบบตายตัว แก้ในหน้า "บทบาทและสิทธิ์" ไม่ได้
// (กันผู้ดูแลระบบให้สิทธิ์อนุมัติกับบทบาทพนักงาน แล้วสร้างบัญชีมาอนุมัติเอง)
const PROTECTED_PERMISSIONS = {
  executive: ["documents.approve", "users.approve"],
  manager: ["documents.approve"],
};
const PROTECTED_KEYS = ["documents.approve", "users.approve", "departments.manage"];

// ผู้ดูแลระบบดูแลระบบได้ แต่สิทธิ์กับ "เอกสาร" ต่ำที่สุด (Least Privilege): เห็นเฉพาะ Metadata
// ไม่เปิดเนื้อหาไฟล์ ไม่ดาวน์โหลด ไม่อัปโหลด ไม่แก้ไข ไม่ลบ ไม่อนุมัติ
const ADMIN_PERMISSIONS = SYSTEM_PERMISSIONS.map((p) => p.key).filter((k) => !["documents.submit", "documents.approve", "users.approve"].includes(k));
const ADMIN_DOC_ACCESS = "meta";
// หมวดหมู่ที่ติดป้าย "เอกสารลับ" (การเงิน เงินเดือน สูตรผลิต ฯลฯ): ผู้ดูแลระบบไม่เห็นแม้รายการเอกสาร
const adminAccessTo = (category) => (category?.confidential ? "none" : ADMIN_DOC_ACCESS);
const ADMIN_SCOPE = {
  canSee: [
    "รายการเอกสารทุกหมวดหมู่ พร้อม Metadata (รหัส ชื่อ หมวดหมู่ ผู้รับผิดชอบ วันตรวจทาน)",
    "สถานะการอนุมัติ และประวัติเวอร์ชันของเอกสาร",
    "ประวัติการใช้งาน (Audit Trail) และรายงานสรุป",
  ],
  cannot: [
    "เปิดดูเนื้อหาไฟล์ (รวมถึงตัวอย่าง PDF) และดาวน์โหลดไฟล์",
    "เพิ่ม อัปโหลด แก้ไข หรือลบเอกสาร",
    "กำหนดสิทธิ์เฉพาะเอกสาร",
    "อนุมัติหรือไม่อนุมัติเอกสาร",
  ],
};

const ACTIONS = {
  LOGIN: { label: "เข้าสู่ระบบ", color: "success" },
  LOGIN_FAILED: { label: "เข้าสู่ระบบไม่สำเร็จ", color: "danger" },
  LOGOUT: { label: "ออกจากระบบ", color: "secondary" },
  PASSWORD_CHANGE: { label: "เปลี่ยนรหัสผ่าน", color: "info" },
  DOC_CREATE: { label: "เพิ่มเอกสาร", color: "success" },
  DOC_UPDATE: { label: "แก้ไขเอกสาร", color: "warning" },
  DOC_VERSION: { label: "อัปโหลดเวอร์ชันใหม่", color: "warning" },
  DOC_DELETE: { label: "ลบเอกสาร", color: "danger" },
  DOC_ARCHIVE: { label: "เก็บถาวรเอกสาร", color: "secondary" },
  SHARE_REQUEST: { label: "ขอแชร์เอกสารข้ามแผนก", color: "info" },
  SHARE_APPROVE: { label: "อนุมัติแชร์เอกสารข้ามแผนก", color: "success" },
  SHARE_REJECT: { label: "ไม่อนุมัติแชร์เอกสารข้ามแผนก", color: "danger" },
  DOC_UNARCHIVE: { label: "นำเอกสารกลับมาใช้", color: "success" },
  DOC_VIEW: { label: "เปิดดูเอกสาร", color: "primary" },
  DOC_DOWNLOAD: { label: "ดาวน์โหลดเอกสาร", color: "primary" },
  DOC_IMPORT: { label: "นำเข้าไฟล์เอกสาร", color: "success" },
  DOC_ACCESS: { label: "กำหนดสิทธิ์เอกสาร", color: "warning" },
  DOC_SUBMIT: { label: "ส่งเอกสารรออนุมัติ", color: "info" },
  DOC_APPROVE: { label: "อนุมัติเอกสาร", color: "success" },
  DOC_REJECT: { label: "ไม่อนุมัติเอกสาร", color: "danger" },
  POSITION_CREATE: { label: "เพิ่มตำแหน่ง", color: "success" },
  POSITION_UPDATE: { label: "แก้ไขตำแหน่ง", color: "warning" },
  POSITION_DELETE: { label: "ลบตำแหน่ง", color: "danger" },
  USER_POSITION: { label: "เปลี่ยนตำแหน่งผู้ใช้", color: "warning" },
  USER_IMPORT: { label: "นำเข้าผู้ใช้งาน", color: "success" },
  PLATFORM_UPDATE: { label: "แก้ไขข้อมูลแพลตฟอร์ม", color: "warning" },
  CATEGORY_CREATE: { label: "เพิ่มหมวดหมู่", color: "success" },
  CATEGORY_UPDATE: { label: "แก้ไขหมวดหมู่", color: "warning" },
  CATEGORY_DELETE: { label: "ลบหมวดหมู่", color: "danger" },
  USER_CREATE: { label: "เพิ่มผู้ใช้งาน", color: "success" },
  USER_UPDATE: { label: "แก้ไขผู้ใช้งาน", color: "warning" },
  USER_STATUS: { label: "เปิด/ปิดบัญชีผู้ใช้", color: "warning" },
  USER_DELETE: { label: "ลบผู้ใช้งาน", color: "danger" },
  DEPT_REQUEST: { label: "ขอสร้างแผนก", color: "info" },
  DEPT_APPROVE: { label: "อนุมัติสร้างแผนก", color: "success" },
  DEPT_REJECT: { label: "ไม่อนุมัติสร้างแผนก", color: "danger" },
  ROLE_REQUEST: { label: "ขอแต่งตั้งบทบาท", color: "info" },
  ROLE_APPROVE: { label: "อนุมัติแต่งตั้งบทบาท", color: "success" },
  ROLE_REJECT: { label: "ไม่อนุมัติแต่งตั้งบทบาท", color: "danger" },
  ROLE_UPDATE: { label: "แก้ไขสิทธิ์ของบทบาท", color: "warning" },
  ACCESS_UPDATE: { label: "กำหนดสิทธิ์หมวดหมู่", color: "warning" },
  ACCESS_REQUEST: { label: "ขอเพิ่มสิทธิ์หมวดหมู่", color: "info" },
  ACCESS_APPROVE: { label: "อนุมัติเพิ่มสิทธิ์หมวดหมู่", color: "success" },
  ACCESS_REJECT: { label: "ไม่อนุมัติเพิ่มสิทธิ์หมวดหมู่", color: "danger" },
  REPORT_EXPORT: { label: "ส่งออกรายงาน", color: "info" },
  SETTINGS_UPDATE: { label: "แก้ไขการตั้งค่า", color: "warning" },
  BACKUP: { label: "สำรองข้อมูล", color: "info" },
  RESTORE: { label: "กู้คืนข้อมูล", color: "danger" },
};

const REVIEW_STATUS = {
  overdue: { label: "เลยกำหนดตรวจทาน", badge: "danger" },
  due: { label: "ใกล้ถึงกำหนด", badge: "warning" },
  ok: { label: "ปกติ", badge: "success" },
  none: { label: "ไม่ระบุ", badge: "secondary" },
};

// เมนูของระบบ + สิทธิ์ที่ต้องมีจึงจะเข้าหน้านั้นได้ (Route Protection)
const ROUTES = {
  dashboard: { label: "แดชบอร์ด", icon: "bi-speedometer2", perm: "dashboard.view" },
  documents: { label: "คลังเอกสาร", icon: "bi-folder2-open", perm: "documents.view" },
  approvals: { label: "รออนุมัติ", icon: "bi-check2-square", perm: "documents.approve" },
  departments: { label: "แผนก", icon: "bi-building", perm: "departments.manage" },
  categories: { label: "หมวดหมู่เอกสาร", icon: "bi-tags", perm: "categories.manage" },
  users: { label: "ผู้ใช้งาน", icon: "bi-people", perm: "users.manage" },
  positions: { label: "ตำแหน่งและแฟ้มข้อมูล", icon: "bi-diagram-3", perm: "positions.manage" },
  access: { label: "บทบาทและสิทธิ์", icon: "bi-shield-lock", perm: "access.manage" },
  logs: { label: "ประวัติการใช้งาน", icon: "bi-clock-history", perm: "logs.view" },
  reports: { label: "รายงาน", icon: "bi-bar-chart-line", perm: "reports.view" },
  settings: { label: "ตั้งค่าและสำรองข้อมูล", icon: "bi-gear", perm: "settings.manage" },
};

const FILE_ICONS = {
  pdf: "bi-file-earmark-pdf text-danger",
  doc: "bi-file-earmark-word text-primary",
  docx: "bi-file-earmark-word text-primary",
  xls: "bi-file-earmark-excel text-success",
  xlsx: "bi-file-earmark-excel text-success",
};

// รหัสผ่านของบัญชีทดสอบ ถูกเก็บเป็นค่า bcrypt hash เท่านั้น
const SEED_PASSWORD_HASHES = {
  admin: "$2a$10$ZDKgBeAQ3zK7JJkKk9rZQOjnutF3NfKozakLilr68ThOC6CyhL/Mq",
  user1: "$2a$10$xv2wubkAWTLXFQwEes0lwOyMbGzj2duZc2jT1VNlc1nY5bp1HefWW",
  user2: "$2a$10$y/l8Mlj1cw3F6HCZVsFuquU/6QxyOocST.wiUtqZd5uQBuvH0HG2q",
  rd01: "$2a$10$2TYBCNxENYzCYrrPgyD3Y.fmp7uqSAvrGtHSdN6vKghwodvWKBGJS",
  executive: "$2a$10$lQcAin6iL2TIMrTuxvNb.uRZS8eEPhFOoWWXtUfzKnQTthjrlyWXG",
  rd02: "$2a$10$h4au2RZML.yFnYy6P6cWTu2F2MpLizTSjVedqTUQMvHsH/koGmK8i",
};

const TEST_ACCOUNTS = [
  ["admin", "admin123", "ผู้ดูแลระบบ"],
  ["executive", "exec123", "หัวหน้า ฝ่ายบริหาร"],
  ["rd01", "rd123", "หัวหน้า ฝ่าย R&D"],
  ["rd02", "rd02pass1", "พนักงาน ฝ่าย R&D"],
  ["user1", "pass123", "พนักงาน ฝ่ายผลิต"],
  ["user2", "pass456", "พนักงาน ฝ่ายบัญชี"],
];

// ---------------------------------------------------------------------------
// ฟังก์ชันช่วยทั่วไป
// ---------------------------------------------------------------------------

const pad = (n) => String(n).padStart(2, "0");
const nowISO = () => new Date().toISOString();
const toLocalDate = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const todayISO = () => toLocalDate(new Date());
const isoToLocalDate = (iso) => (iso ? toLocalDate(new Date(iso)) : "");

function addDaysISO(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return toLocalDate(d);
}

function daysAgoISO(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString();
}

function parseLocalDate(value) {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function daysUntil(value) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((parseLocalDate(value) - today) / 86400000);
}

function uid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const formatDate = (value) => {
  if (!value) return "-";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? parseLocalDate(value) : new Date(value);
  return date.toLocaleDateString("th-TH", { year: "numeric", month: "short", day: "numeric" });
};

const formatDateTime = (iso) =>
  iso
    ? new Date(iso).toLocaleString("th-TH", {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : "-";

function formatSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const fileExt = (name) => (name.includes(".") ? name.split(".").pop().toLowerCase() : "");
const docStatus = (doc) => doc.status ?? "approved";
const isArchived = (doc) => docStatus(doc) === "archived";
const versionStatus = (v) => v.status ?? "approved";
const sortVersions = (versions) => [...versions].sort((a, b) => Number(a.version) - Number(b.version) || String(a.uploadedAt).localeCompare(String(b.uploadedAt)));
const approvedVersions = (doc) => doc.versions.filter((v) => versionStatus(v) === "approved");
const pendingVersion = (doc) => doc.versions.find((v) => versionStatus(v) === "pending") ?? null;
// เวอร์ชันปัจจุบัน = เวอร์ชันที่อนุมัติแล้วซึ่งเลขสูงสุด (เอกสารใหม่ที่ยังไม่อนุมัติ ใช้เวอร์ชันที่รออนุมัติแทน)
const currentVersion = (doc) =>
  approvedVersions(doc).reduce((top, v) => (!top || Number(v.version) > Number(top.version) ? v : top), null) ?? pendingVersion(doc) ?? doc.versions[0];
const nextVersionNumber = (doc) => Math.max(0, ...approvedVersions(doc).map((v) => Number(v.version) || 0)) + 1;
const fileMime = (file) => file.type || FILE_TYPES[fileExt(file.name)]?.mime || "application/octet-stream";
const hasAccess = (level, needed) => ACCESS_LEVELS[level].rank >= ACCESS_LEVELS[needed].rank;
const getBcrypt = () => bcrypt;

function validateFile(file) {
  const ext = fileExt(file.name);
  if (!ALLOWED_EXTENSIONS.includes(ext)) {
    return `ไม่รองรับไฟล์ประเภท ${ext ? "." + ext : "นี้"} (รองรับเฉพาะ ${ALLOWED_EXTENSIONS.map((e) => "." + e).join(", ")})`;
  }
  if (file.size > MAX_FILE_SIZE) return `ไฟล์มีขนาด ${formatSize(file.size)} เกินกำหนดสูงสุด ${MAX_FILE_SIZE_LABEL}`;
  if (file.size === 0) return "ไฟล์ว่างเปล่า";
  return null;
}

function reviewStatus(reviewDate, warnDays) {
  if (!reviewDate) return "none";
  const days = daysUntil(reviewDate);
  if (days < 0) return "overdue";
  if (days <= warnDays) return "due";
  return "ok";
}

function reviewText(reviewDate) {
  const days = daysUntil(reviewDate);
  if (days < 0) return `เลยกำหนด ${-days} วัน`;
  if (days === 0) return "ครบกำหนดวันนี้";
  return `อีก ${days} วัน`;
}

function clientInfo() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "-";
  return `${browser} / ${os}`;
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const blobToDataUrl = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

const dataUrlToBlob = (dataUrl) => fetch(dataUrl).then((r) => r.blob());

// ---------------------------------------------------------------------------
// ที่เก็บไฟล์เอกสาร (IndexedDB) — เก็บตัวไฟล์จริงของแต่ละเวอร์ชัน
// ---------------------------------------------------------------------------

const FILE_DB_NAME = "fdms-files";
const FILE_STORE = "blobs";

function openFileDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(FILE_DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(FILE_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function fileTx(mode, run) {
  const idb = await openFileDb();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(FILE_STORE, mode);
    const result = run(tx.objectStore(FILE_STORE));
    tx.oncomplete = () => {
      idb.close();
      resolve(typeof result === "function" ? result() : result?.result);
    };
    tx.onerror = () => reject(tx.error);
  });
}

const fileStore = {
  put: (key, blob) => fileTx("readwrite", (s) => s.put(blob, key)),
  get: (key) => fileTx("readonly", (s) => s.get(key)),
  remove: (keys) => fileTx("readwrite", (s) => keys.forEach((k) => s.delete(k))),
  clear: () => fileTx("readwrite", (s) => s.clear()),
  entries: () =>
    fileTx("readonly", (s) => {
      const keys = s.getAllKeys();
      const values = s.getAll();
      return () => keys.result.map((key, i) => [key, values.result[i]]);
    }),
};

// ---------------------------------------------------------------------------
// ฐานข้อมูลของระบบ (เก็บใน localStorage) และข้อมูลตั้งต้น
// ---------------------------------------------------------------------------

const DEFAULT_SETTINGS = {
  orgName: "Role-Based Access Control System",
  systemName: "FDMS Workspace",
  address: "",
  contact: "",
  reviewWarnDays: 30,
  autoBackupDays: 1,
};

// สิทธิ์ระดับเอกสาร: inherit = ใช้สิทธิ์ตามหมวดหมู่, custom = กำหนดเฉพาะเอกสารนี้ (รายตำแหน่ง/รายบุคคล)
const defaultDocAccess = () => ({ mode: "inherit", positions: {}, users: {} });

function seedDocument({ id, code, name, categoryId, ownerId, reviewInDays, description, versions, access }) {
  const vs = versions.map(([fileName, fileSize, daysAgo, uploadedBy, note], i) => ({
    version: i + 1,
    fileName,
    fileType: fileExt(fileName),
    fileSize,
    uploadedAt: daysAgoISO(daysAgo),
    uploadedBy,
    blobKey: null,
    note,
  }));
  return {
    id,
    code,
    name,
    categoryId,
    ownerId,
    reviewDate: addDaysISO(reviewInDays),
    description,
    createdAt: vs[0].uploadedAt,
    createdBy: vs[0].uploadedBy,
    updatedAt: vs[vs.length - 1].uploadedAt,
    versions: vs,
    access: access ?? defaultDocAccess(),
  };
}

function createSeedDb() {
  const createdAt = daysAgoISO(90);
  const position = (id, name, roleId, department, description, categoryAccess = {}) => ({
    id,
    name,
    roleId,
    department,
    description,
    categoryAccess,
  });
  const positions = [
    position("p1", "ผู้ดูแลระบบ", "admin", "ฝ่ายบริหาร", "ดูแลระบบและข้อมูลทั้งหมด"),
    position("p2", "ผู้บริหาร (CEO)", "executive", "ฝ่ายบริหาร", "ผู้บริหารสูงสุด ดาวน์โหลดเอกสารได้ทุกหมวด"),
    position("p3", "หัวหน้าฝ่ายวิจัยและพัฒนา", "manager", "ฝ่ายวิจัยและพัฒนา (R&D)", "รับผิดชอบสูตรและผลการทดสอบ"),
    position("p4", "เจ้าหน้าที่วิจัยและพัฒนา", "operator", "ฝ่ายวิจัยและพัฒนา (R&D)", "ปฏิบัติงานทดสอบสูตร"),
    position("p5", "หัวหน้าฝ่ายผลิต", "manager", "ฝ่ายผลิต", "ควบคุมแผนการผลิต", { c5: "download" }),
    position("p6", "พนักงานฝ่ายผลิต", "operator", "ฝ่ายผลิต", "ปฏิบัติงานสายการผลิต", { c5: "read" }),
    position("p7", "พนักงานบัญชี", "operator", "ฝ่ายบัญชีและการเงิน", "จัดทำรายงานการเงิน"),
    position("p8", "เจ้าหน้าที่ควบคุมคุณภาพ", "operator", "ฝ่ายควบคุมคุณภาพ (QC)", "ตรวจสอบคุณภาพวัตถุดิบและสินค้า", { c3: "read" }),
  ];
  const user = (id, username, name, positionId) => {
    const p = positions.find((x) => x.id === positionId);
    return {
      id,
      username,
      name,
      positionId,
      roleId: p.roleId,
      department: p.department,
      passwordHash: SEED_PASSWORD_HASHES[username],
      active: true,
      createdAt,
      lastLoginAt: null,
    };
  };

  return {
    version: DB_VERSION,
    departments: DEPARTMENTS,
    settings: { ...DEFAULT_SETTINGS },
    positions,
    users: [
      user("u1", "admin", "ผู้ดูแลระบบ (Admin)", "p1"),
      user("u2", "user1", "เมษา หน้าร้อน", "p6"),
      user("u3", "user2", "ปลายฝน ต้นหนาว", "p7"),
      user("u4", "rd01", "ทะเล อันดามัน (R&D)", "p3"),
      user("u5", "executive", "ดร.ธนินท์ (CEO)", "p2"),
      user("u6", "rd02", "สมหญิง วิจัยดี (R&D)", "p4"),
    ],
    roles: [
      {
        id: "admin",
        name: "ผู้ดูแลระบบ (Admin)",
        description: "ดูแลผู้ใช้ สิทธิ์ หมวดหมู่ และการตั้งค่า · เอกสารเห็นเฉพาะข้อมูล ไม่เห็นเนื้อหาไฟล์",
        locked: true,
        permissions: ADMIN_PERMISSIONS,
      },
      {
        id: "executive",
        name: "ผู้บริหาร (Executive)",
        description: "ดูภาพรวมและรายงาน อนุมัติการแต่งตั้งหัวหน้า และอนุมัติเอกสารแทนแผนกที่ยังไม่มีหัวหน้า",
        permissions: ["dashboard.view", "documents.view", ...WORKFLOW_DEFAULTS.executive, "logs.view", "reports.view"],
      },
      {
        id: "manager",
        name: "หัวหน้าแผนก (Manager)",
        description: "อนุมัติเอกสารของแผนกตนเอง และดูรายงาน",
        permissions: ["dashboard.view", "documents.view", ...WORKFLOW_DEFAULTS.manager, "reports.view"],
      },
      {
        id: "operator",
        name: "พนักงานทั่วไป (Operator)",
        description: "อัปโหลด/แก้ไขเอกสารของแผนกตนเอง แล้วส่งให้หัวหน้าอนุมัติ",
        permissions: ["dashboard.view", "documents.view", ...WORKFLOW_DEFAULTS.operator],
      },
    ],
    categories: [
      { id: "c1", name: "เอกสารบริษัท", codePrefix: "ADM", icon: "📁", color: "#3B82F6", department: "", description: "นโยบาย คู่มือ และแผนงานที่ใช้ร่วมกันทุกแผนก", userPermissions: {} },
      { id: "c2", name: "รายงานการเงิน", codePrefix: "FIN", icon: "💼", color: "#10B981", department: "ฝ่ายบัญชีและการเงิน", description: "รายงานและงบการเงิน", userPermissions: {}, confidential: true },
      { id: "c3", name: "โปรเจกต์ (House Brand)", codePrefix: "PRD", icon: "🗂️", color: "#8B5CF6", department: "ฝ่ายผลิต", description: "แผนงานและไทม์ไลน์การผลิต", userPermissions: {} },
      { id: "c4", name: "เอกสารใบพัฒนาสูตร (OEM)", codePrefix: "RD", icon: "🧪", color: "#EC4899", department: "ฝ่ายวิจัยและพัฒนา (R&D)", description: "สูตรผลิตภัณฑ์และผลการทดสอบ", userPermissions: {}, confidential: true },
      { id: "c5", name: "เอกสารควบคุมคุณภาพ (QC)", codePrefix: "QC", icon: "✅", color: "#F59E0B", department: "ฝ่ายควบคุมคุณภาพ (QC)", description: "มาตรฐานและแบบฟอร์มตรวจสอบคุณภาพ", userPermissions: {} },
    ],
    documents: [
      seedDocument({ id: "d1", code: "DOC-ADM-001", name: "นโยบายบริษัท", categoryId: "c1", ownerId: "u1", reviewInDays: 10, description: "เนื้อหานโยบายบริษัท", versions: [["นโยบายบริษัท.pdf", 250880, 80, "u1", "เวอร์ชันเริ่มต้น"]] }),
      seedDocument({ id: "d2", code: "DOC-ADM-002", name: "คู่มือพนักงาน", categoryId: "c1", ownerId: "u1", reviewInDays: 120, description: "คู่มือสำหรับพนักงานใหม่", versions: [["คู่มือพนักงาน.docx", 1258291, 70, "u1", "เวอร์ชันเริ่มต้น"]] }),
      seedDocument({ id: "d3", code: "DOC-ADM-003", name: "แผนงานประจำปี", categoryId: "c1", ownerId: "u5", reviewInDays: -5, description: "แผนงานและเป้าหมายประจำปี", versions: [["แผนงานประจำปี.xlsx", 911360, 60, "u1", "เวอร์ชันเริ่มต้น"]] }),
      seedDocument({ id: "d4", code: "DOC-FIN-001", name: "รายงาน Q1 2025", categoryId: "c2", ownerId: "u3", reviewInDays: 60, description: "รายงานการเงินไตรมาสที่ 1", versions: [["รายงาน Q1 2025.pdf", 3565158, 50, "u1", "เวอร์ชันเริ่มต้น"]] }),
      seedDocument({ id: "d5", code: "DOC-FIN-002", name: "งบดุล 2024", categoryId: "c2", ownerId: "u3", reviewInDays: 20, description: "งบดุลประจำปี 2024", versions: [["งบดุล 2024.xlsx", 580608, 45, "u1", "เวอร์ชันเริ่มต้น"]] }),
      seedDocument({ id: "d6", code: "DOC-FIN-003", name: "สรุปรายได้", categoryId: "c2", ownerId: "u3", reviewInDays: 200, description: "สรุปรายได้และค่าใช้จ่าย", versions: [["สรุปรายได้.pdf", 1153434, 40, "u1", "เวอร์ชันเริ่มต้น"]] }),
      seedDocument({ id: "d7", code: "DOC-PRD-001", name: "แผนโปรเจกต์ Alpha", categoryId: "c3", ownerId: "u2", reviewInDays: 45, description: "แผนงานสำหรับโปรเจกต์ Alpha", versions: [["แผนโปรเจกต์ Alpha.docx", 2202009, 30, "u1", "เวอร์ชันเริ่มต้น"]] }),
      seedDocument({ id: "d8", code: "DOC-PRD-002", name: "ไทม์ไลน์การผลิต", categoryId: "c3", ownerId: "u2", reviewInDays: -2, description: "ตารางเวลาการทำงาน", versions: [["ไทม์ไลน์.xlsx", 455680, 28, "u1", "เวอร์ชันเริ่มต้น"]] }),
      seedDocument({
        id: "d9",
        code: "DOC-RD-001",
        name: "สูตรพัฒนาผลิตภัณฑ์ A",
        categoryId: "c4",
        ownerId: "u4",
        reviewInDays: 7,
        description: "รายละเอียดส่วนผสมและขั้นตอนการผลิตผลิตภัณฑ์ A",
        versions: [
          ["สูตรพัฒนาผลิตภัณฑ์ A_v1.pdf", 1572864, 60, "u4", "เวอร์ชันเริ่มต้น"],
          ["สูตรพัฒนาผลิตภัณฑ์ A_v2.pdf", 1610612, 5, "u4", "ปรับสัดส่วนสารให้ความชื้น"],
        ],
      }),
      seedDocument({ id: "d10", code: "DOC-RD-002", name: "รายงานการทดสอบความชื้นสาร", categoryId: "c4", ownerId: "u4", reviewInDays: 90, description: "ผลการทดสอบ Stability Test สัปดาห์ที่ 4", versions: [["รายงานการทดสอบความชื้นสาร.xlsx", 634880, 4, "u4", "เวอร์ชันเริ่มต้น"]], access: { mode: "custom", positions: { p2: "read", p3: "edit", p4: "download", p8: "read" }, users: {} } }),
      seedDocument({ id: "d11", code: "DOC-QC-001", name: "มาตรฐานการตรวจสอบคุณภาพ (QC Checklist)", categoryId: "c5", ownerId: "u1", reviewInDays: 25, description: "เกณฑ์การตรวจรับวัตถุดิบและสินค้าสำเร็จรูป", versions: [["QC Checklist.pdf", 512000, 20, "u1", "เวอร์ชันเริ่มต้น"]] }),
    ],
    activityLogs: [],
    notifications: [],
    departmentRequests: [],
  };
}

// สร้าง/ลบการแจ้งเตือน Review Date ให้ตรงกับสถานะเอกสารล่าสุด (ตาราง Notifications)
function syncNotifications(db) {
  const existing = new Map(db.notifications.map((n) => [n.id, n]));
  const next = [];
  for (const doc of db.documents) {
    if (isArchived(doc)) continue;
    const status = reviewStatus(doc.reviewDate, db.settings.reviewWarnDays);
    if (status !== "due" && status !== "overdue") continue;
    const id = `${doc.id}|${doc.reviewDate}|${status}`;
    next.push(existing.get(id) ?? { id, documentId: doc.id, status, createdAt: nowISO(), readBy: [] });
  }
  const unchanged = next.length === db.notifications.length && next.every((n, i) => n === db.notifications[i]);
  return unchanged ? db : { ...db, notifications: next };
}

// ผู้ใช้ที่สังกัดตำแหน่ง จะได้บทบาทและแผนกตามตำแหน่งเสมอ (คนเปลี่ยน สิทธิ์เปลี่ยนตามตำแหน่ง)
function syncPositions(db) {
  const byId = new Map(db.positions.map((p) => [p.id, p]));
  let changed = false;
  const users = db.users.map((u) => {
    const p = byId.get(u.positionId);
    if (!p || (u.roleId === p.roleId && u.department === p.department)) return u;
    changed = true;
    return { ...u, roleId: p.roleId, department: p.department };
  });
  return changed ? { ...db, users } : db;
}

const finalizeDb = (db) => syncNotifications(syncPositions(db.departmentRequests ? db : { ...db, departmentRequests: [] }));
const hasActiveAdmin = (db) => db.users.some((u) => u.roleId === "admin" && u.active);

function isValidDb(db) {
  return (
    db?.version === DB_VERSION &&
    ["users", "roles", "positions", "categories", "documents", "activityLogs", "notifications"].every((k) => Array.isArray(db[k])) &&
    db.settings
  );
}

// แปลงฐานข้อมูลรุ่นเก่า (v1 ไม่มีตำแหน่ง) ให้เป็นรุ่นปัจจุบัน — คืนค่า null ถ้าไม่ใช่ข้อมูลของระบบ
function upgradeDb(db) {
  if (db?.version === 1 && Array.isArray(db.users)) {
    const roleLabel = { admin: "ผู้ดูแลระบบ", manager: "หัวหน้า", operator: "พนักงาน" };
    const positions = [];
    const users = db.users.map((u) => {
      let p = positions.find((x) => x.roleId === u.roleId && x.department === u.department);
      if (!p) {
        p = { id: uid(), name: `${roleLabel[u.roleId] ?? u.roleId} ${u.department}`, roleId: u.roleId, department: u.department, description: "", categoryAccess: {} };
        positions.push(p);
      }
      return { ...u, positionId: p.id };
    });
    db = {
      ...db,
      version: 2,
      positions,
      users,
      settings: { ...DEFAULT_SETTINGS, ...db.settings },
      roles: db.roles,
      documents: db.documents.map((d) => ({ ...d, access: d.access ?? defaultDocAccess() })),
    };
  }
  return isValidDb(db) ? finalizeDb({ ...db, roles: normalizeRoles(db.roles) }) : null;
}

// บทบาทจากข้อมูลรุ่นเก่ายังไม่มีสิทธิ์ Flow เอกสาร จึงเติมค่าเริ่มต้นตามบทบาทจริงให้
// ส่วนผู้ดูแลระบบใช้ชุดสิทธิ์ที่กำหนดในโค้ดเสมอ (เอกสารเห็นเฉพาะข้อมูล) ไม่ว่าในฐานข้อมูลจะเก็บไว้อย่างไร
function normalizeRoles(roles) {
  return roles.map((r) => {
    if (r.id === "admin") return { ...r, locked: true, permissions: ADMIN_PERMISSIONS };
    let permissions = r.permissions ?? [];
    const legacy = !permissions.some((p) => p.startsWith("documents.") && p !== "documents.view");
    if (legacy && WORKFLOW_DEFAULTS[r.id]) permissions = [...permissions, ...WORKFLOW_DEFAULTS[r.id]];
    // สิทธิ์อนุมัติใช้ตามที่กำหนดในโค้ดเสมอ ไม่ว่าในฐานข้อมูลจะถูกแก้เป็นอะไร
    permissions = [...permissions.filter((p) => !PROTECTED_KEYS.includes(p)), ...(PROTECTED_PERMISSIONS[r.id] ?? [])];
    return { ...r, permissions };
  });
}

function loadDb() {
  try {
    const db = upgradeDb(JSON.parse(localStorage.getItem(STORAGE_KEY)));
    if (db) return db;
  } catch (err) {
    console.error("โหลดฐานข้อมูลไม่สำเร็จ", err);
  }
  return finalizeDb(createSeedDb());
}

function createLog(user, action, target, detail, page) {
  return {
    id: uid(),
    at: nowISO(),
    userId: user?.id ?? null,
    username: user?.username ?? "-",
    userName: user?.name ?? "ผู้ไม่ระบุตัวตน",
    action,
    target: target ?? "",
    detail: detail ?? "",
    location: `${page} · ${clientInfo()}`,
  };
}

const addLogs = (db, entries) => ({
  ...db,
  activityLogs: [...[].concat(entries).filter(Boolean).reverse(), ...db.activityLogs].slice(0, MAX_LOGS),
});

// สิทธิ์ตามบทบาทและโครงสร้างองค์กร (แผนก) ก่อนผู้ดูแลระบบกำหนดสิทธิ์รายบุคคล
// พนักงานและหัวหน้าในแผนกเจ้าของหมวดหมู่ได้ "อัปโหลด/แก้ไข" (พนักงานต้องส่งอนุมัติ หัวหน้าเป็นผู้อนุมัติ)
function defaultAccess(user, category) {
  if (user.roleId === "admin") return adminAccessTo(category);
  if (user.roleId === "executive") return "download";
  const shared = !category.department;
  const sameDept = category.department === user.department;
  // หัวหน้าไม่เห็นเอกสารแผนกอื่นโดยปริยาย ต้องได้รับสิทธิ์ (รายคน/รายตำแหน่ง/รายเอกสาร) ที่ผ่านการอนุมัติก่อน
  if (user.roleId === "manager") return sameDept ? "edit" : shared ? "download" : "none";
  return sameDept ? "edit" : shared ? "read" : "none";
}

// สิทธิ์ของตำแหน่งต่อหมวดหมู่: ค่าที่กำหนดให้ตำแหน่ง หรือค่าเริ่มต้นตามบทบาท/แผนกของตำแหน่ง
function positionCategoryAccess(position, category) {
  if (position.roleId === "admin") return adminAccessTo(category);
  return position.categoryAccess?.[category.id] ?? defaultAccess(position, category);
}

// ลำดับความสำคัญ: กำหนดรายบุคคล > ตำแหน่ง > บทบาท/แผนก
function effectiveAccess(db, user, category) {
  if (!user || !category) return "none";
  if (user.roleId === "admin") return adminAccessTo(category);
  const override = category.userPermissions?.[user.id];
  if (override) return override;
  const position = db.positions.find((p) => p.id === user.positionId);
  return position ? positionCategoryAccess(position, category) : defaultAccess(user, category);
}

const roleHas = (db, user, perm) =>
  !!user && (user.roleId === "admin" ? ADMIN_PERMISSIONS : db.roles.find((r) => r.id === user.roleId)?.permissions ?? []).includes(perm);

// สิทธิ์ต่อเอกสารตามหมวดหมู่หรือสิทธิ์เฉพาะเอกสาร (ยังไม่คิดสถานะการอนุมัติ)
function baseDocumentAccess(db, user, doc) {
  if (!user) return "none";
  if (user.roleId === "admin") return adminAccessTo(db.categories.find((c) => c.id === doc.categoryId));
  if (doc.access?.mode === "custom") {
    if (doc.ownerId === user.id) return "edit";
    return doc.access.users?.[user.id] ?? doc.access.positions?.[user.positionId] ?? "none";
  }
  return effectiveAccess(db, user, db.categories.find((c) => c.id === doc.categoryId));
}

// หัวหน้าที่มีสิทธิ์อนุมัติ และมีสิทธิ์อัปโหลด/แก้ไขเอกสารนั้น เป็นผู้อนุมัติ
const deptHasManager = (db, department) => db.users.some((u) => u.active && u.roleId === "manager" && u.department === department);

// หัวหน้าแผนกอนุมัติเอกสารที่ตนอัปโหลด/แก้ไขได้ · ผู้บริหารอนุมัติแทนเฉพาะแผนกที่ยังไม่มีหัวหน้า
function canApproveDoc(db, user, doc) {
  if (!roleHas(db, user, "documents.approve")) return false;
  if (user.roleId === "executive") {
    const category = db.categories.find((c) => c.id === doc.categoryId);
    return !!category && !deptHasManager(db, category.department) && hasAccess(baseDocumentAccess(db, user, doc), "download");
  }
  // หัวหน้าอนุมัติได้เฉพาะเอกสารในหมวดหมู่ของแผนกตนเอง (สิทธิ์รายบุคคล/สิทธิ์เฉพาะเอกสารไม่ทำให้เป็นผู้อนุมัติแผนกอื่น)
  const category = db.categories.find((c) => c.id === doc.categoryId);
  return !!category && category.department === user.department && baseDocumentAccess(db, user, doc) === "edit";
}
// ผู้ที่จะได้รับและอนุมัติเอกสารของหมวดหมู่นี้: หัวหน้าแผนกเจ้าของหมวดหมู่ ถ้าแผนกยังไม่มีหัวหน้า (หรือเป็นหมวดใช้ร่วมกัน) → ผู้บริหาร
function approversOf(db, category) {
  const heads = category?.department ? db.users.filter((u) => u.active && u.roleId === "manager" && u.department === category.department) : [];
  return heads.length ? heads : db.users.filter((u) => u.active && u.roleId === "executive" && roleHas(db, u, "documents.approve"));
}

// เจ้าของข้อมูลคือหัวหน้าแผนกเจ้าของหมวดหมู่ — การเพิ่มสิทธิ์เข้าถึงหมวดหมู่ต้องให้หัวหน้าแผนกนั้นอนุมัติ
// (หมวดหมู่ใช้ร่วมกัน หรือแผนกที่ยังไม่มีหัวหน้า → ผู้บริหารอนุมัติ)
function canApproveCategoryAccess(db, user, category) {
  if (!user?.active) return false;
  if (category.department && deptHasManager(db, category.department)) return user.roleId === "manager" && user.department === category.department;
  return roleHas(db, user, "users.approve");
}
const isRaise = (from, to) => ACCESS_LEVELS[to].rank > ACCESS_LEVELS[from].rank;

const canSubmitDoc = (db, user, doc) =>
  !isArchived(doc) && roleHas(db, user, "documents.submit") && baseDocumentAccess(db, user, doc) === "edit";

// เอกสารที่ยังไม่อนุมัติ เห็นได้เฉพาะผู้ส่ง ผู้อนุมัติ และผู้ดูแลระบบ (ดูอย่างเดียว)
function documentAccess(db, user, doc) {
  const base = baseDocumentAccess(db, user, doc);
  // ผู้บริหารเห็นเอกสารที่รออนุมัติของทุกแผนกได้ (ดูอย่างเดียว) ส่วนผู้อนุมัติคือหัวหน้าแผนกเจ้าของ
  if (docStatus(doc) === "approved" || user?.roleId === "admin" || user?.roleId === "executive") return base;
  return doc.createdBy === user?.id || canApproveDoc(db, user, doc) ? base : "none";
}

// สิทธิ์เฉพาะเอกสารที่ให้ "ข้ามแผนก" (ตำแหน่ง/คนนอกแผนกเจ้าของหมวดหมู่) และสูงกว่าสิทธิ์ที่เขามีอยู่แล้ว
// ต้องให้ผู้บริหารอนุมัติก่อน → แยกเป็น effective (มีผลทันที) กับ pending (รออนุมัติ)
function splitCrossDeptGrants(db, access, prevAccess, category) {
  const dept = category?.department;
  if (!dept || access?.mode !== "custom") return { effective: access, pending: null };
  const rank = (l) => ACCESS_LEVELS[l ?? "none"].rank;
  const effective = { ...access, positions: { ...(access.positions ?? {}) }, users: { ...(access.users ?? {}) } };
  const pending = { positions: {}, users: {} };
  let any = false;
  for (const [id, level] of Object.entries(access.positions ?? {})) {
    const pos = db.positions.find((p) => p.id === id);
    if (!pos || pos.department === dept || level === "none") continue;
    const baseline = prevAccess?.positions?.[id] ?? positionCategoryAccess(pos, category);
    if (rank(level) <= rank(baseline)) continue;
    pending.positions[id] = level;
    effective.positions[id] = baseline;
    any = true;
  }
  for (const [id, level] of Object.entries(access.users ?? {})) {
    const u = db.users.find((x) => x.id === id);
    if (!u || u.department === dept || !level) continue;
    const baseline = prevAccess?.users?.[id] ?? effectiveAccess(db, u, category);
    if (rank(level) <= rank(baseline)) continue;
    pending.users[id] = level;
    if (prevAccess?.users?.[id]) effective.users[id] = prevAccess.users[id];
    else delete effective.users[id];
    any = true;
  }
  return { effective, pending: any ? pending : null };
}

function positionDocumentAccess(db, position, doc) {
  if (position.roleId === "admin") return adminAccessTo(db.categories.find((c) => c.id === doc.categoryId));
  if (doc.access?.mode === "custom") return doc.access.positions?.[position.id] ?? "none";
  const category = db.categories.find((c) => c.id === doc.categoryId);
  return category ? positionCategoryAccess(position, category) : "none";
}

function suggestCode(db, category) {
  const prefix = `DOC-${category?.codePrefix || "GEN"}-`;
  const max = db.documents.reduce((m, d) => {
    if (!d.code.startsWith(prefix)) return m;
    const n = Number(d.code.slice(prefix.length));
    return Number.isFinite(n) ? Math.max(m, n) : m;
  }, 0);
  return `${prefix}${String(max + 1).padStart(3, "0")}`;
}

// ---------------------------------------------------------------------------
// สำรองข้อมูล (Backup and Recovery)
// ---------------------------------------------------------------------------

function readAutoBackups() {
  try {
    return JSON.parse(localStorage.getItem(AUTO_BACKUP_KEY)) ?? [];
  } catch {
    return [];
  }
}

function createAutoBackup(db, { force = false } = {}) {
  const days = Number(db.settings.autoBackupDays) || 0;
  if (!force && days <= 0) return false;
  const list = readAutoBackups();
  const last = list[0];
  if (!force && last && Date.now() - new Date(last.createdAt).getTime() < days * 86400000) return false;
  const entry = { id: uid(), createdAt: nowISO(), db };
  try {
    localStorage.setItem(AUTO_BACKUP_KEY, JSON.stringify([entry, ...list].slice(0, MAX_AUTO_BACKUPS)));
    return true;
  } catch (err) {
    console.error("สำรองข้อมูลอัตโนมัติไม่สำเร็จ", err);
    return false;
  }
}

async function buildBackupFile(db) {
  const files = [];
  for (const [key, blob] of await fileStore.entries()) {
    files.push({ key, type: blob.type, dataUrl: await blobToDataUrl(blob) });
  }
  return { app: "FDMS", version: DB_VERSION, exportedAt: nowISO(), db, files };
}

// ---------------------------------------------------------------------------
// ส่งออกรายงาน: Microsoft Excel (SpreadsheetML) และ PDF (ผ่านหน้าพิมพ์ของเบราว์เซอร์)
// ---------------------------------------------------------------------------

const escapeXml = (v) =>
  String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function exportExcel(filename, sheets) {
  const cell = (v) =>
    typeof v === "number"
      ? `<Cell><Data ss:Type="Number">${v}</Data></Cell>`
      : `<Cell><Data ss:Type="String">${escapeXml(v)}</Data></Cell>`;
  const sheetXml = sheets
    .map((s) => {
      const name = escapeXml(s.name.replace(/[:\\/?*[\]]/g, " ").slice(0, 31));
      const header = `<Row>${s.columns.map((c) => `<Cell ss:StyleID="h"><Data ss:Type="String">${escapeXml(c)}</Data></Cell>`).join("")}</Row>`;
      const rows = s.rows.map((r) => `<Row>${r.map(cell).join("")}</Row>`).join("");
      return `<Worksheet ss:Name="${name}"><Table>${header}${rows}</Table></Worksheet>`;
    })
    .join("");
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
<Styles><Style ss:ID="h"><Font ss:Bold="1"/><Interior ss:Color="#E5E7EB" ss:Pattern="Solid"/></Style></Styles>
${sheetXml}
</Workbook>`;
  saveBlob(new Blob([xml], { type: "application/vnd.ms-excel" }), `${filename}.xls`);
}

function exportPdf(title, sections) {
  const table = (s) => `
    <h2>${escapeXml(s.name)}</h2>
    <table>
      <thead><tr>${s.columns.map((c) => `<th>${escapeXml(c)}</th>`).join("")}</tr></thead>
      <tbody>${
        s.rows.length
          ? s.rows.map((r) => `<tr>${r.map((v) => `<td>${escapeXml(v)}</td>`).join("")}</tr>`).join("")
          : `<tr><td colspan="${s.columns.length}">ไม่มีข้อมูล</td></tr>`
      }</tbody>
    </table>`;
  const html = `<!doctype html><html lang="th"><head><meta charset="utf-8"><title>${escapeXml(title)}</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Sarabun:wght@400;600&display=swap">
<style>
  @page { size: A4; margin: 14mm; }
  body { font-family: Sarabun, sans-serif; font-size: 12px; color: #111; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  h2 { font-size: 14px; margin: 18px 0 6px; }
  .meta { color: #555; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #bbb; padding: 4px 6px; text-align: left; }
  th { background: #eee; }
  tr { page-break-inside: avoid; }
</style></head><body>
<h1>${escapeXml(title)}</h1>
<div class="meta">ระบบจัดการคลังเอกสารโรงงาน (FDMS) · ออกรายงานเมื่อ ${escapeXml(formatDateTime(nowISO()))}</div>
${sections.map(table).join("")}
</body></html>`;

  const iframe = document.createElement("iframe");
  iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  iframe.onload = () => {
    const win = iframe.contentWindow;
    const cleanup = () => setTimeout(() => iframe.remove(), 500);
    win.onafterprint = cleanup;
    (win.document.fonts?.ready ?? Promise.resolve()).then(() => {
      win.focus();
      win.print();
    });
  };
  iframe.srcdoc = html;
  document.body.appendChild(iframe);
}

// อ่านไฟล์ CSV (รองรับเครื่องหมายคำพูด และ BOM จากไฟล์ "CSV UTF-8" ของ Excel)
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((v) => v.trim() !== ""));
}

function saveCsv(filename, rows) {
  const csv = rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
  saveBlob(new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" }), filename);
}

// ---------------------------------------------------------------------------
// การเชื่อมต่อ Backend (Laravel 12 + MySQL 8)
//   เปิดใช้: สร้างไฟล์ .env ที่ root โปรเจกต์ แล้วใส่ VITE_API_URL=http://localhost:8000
//   ไม่ตั้งค่า: ทำงานแบบโหมดสาธิต เก็บข้อมูลในเบราว์เซอร์ (localStorage + IndexedDB)
//   รายละเอียด API ทั้งหมดดูที่ fdms-mysql-kit/API.md
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// การเชื่อมต่อ Supabase
// ---------------------------------------------------------------------------
const SUPABASE_URL = "https://ppscvuefutstamzcnksh.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_iV8T94V14Yoy8zy0_5eZvQ_PqeRzUda"; // <--- นำคีย์ยาวๆ ที่ก๊อปปี้มา วางแทนข้อความภาษาไทยในเครื่องหมายคำพูดนี้

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
// โหมดสาธิต (เก็บข้อมูลในเบราว์เซอร์) ใช้ได้เฉพาะตอนรัน npm run dev ที่ตั้ง VITE_DEMO_MODE=true ใน .env.local
// build สำหรับ deploy จะใช้ Supabase เสมอ
const USE_API = !(import.meta.env.DEV && import.meta.env.VITE_DEMO_MODE === "true");
const TOKEN_KEY = "fdms-token";

class ApiError extends Error {
  constructor(status, message, errors) {
    super(message);
    this.status = status;
    this.errors = errors;
  }
}

// Supabase ไม่ throw เมื่อเกิดข้อผิดพลาด แต่คืน { error } มาแทน จึงต้องแปลงเป็น ApiError เอง
function unwrap({ data, error }) {
  if (error) throw new ApiError(error.status ?? 500, error.message);
  return data;
}

// ส่งข้อมูล JSON พร้อมไฟล์แบบ multipart: field "data" = JSON, field "file" หรือ "files[]" = ไฟล์
function formWithFiles(data, files, field = "file") {
  const fd = new FormData();
  fd.append("data", JSON.stringify(data));
  [].concat(files ?? []).forEach((f) => fd.append(field, f));
  return fd;
}

const api = {
  login: async (username, password) => {
    const { data: user, error } = await supabase.from('users').select('*').eq('username', username).maybeSingle();
    if (error) throw new ApiError(500, error.message);
    // ตรวจด้วย bcrypt เท่านั้น — ไม่มีรหัสผ่านลัด และไม่บอกว่าบัญชีมีอยู่จริงหรือไม่ถ้ารหัสผ่านผิด
    const ok = !!user?.password_hash && (await bcrypt.compare(password, user.password_hash));
    if (!ok) throw new ApiError(401, "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง");
    if (!user.active) throw new ApiError(403, "บัญชีนี้ถูกปิดการใช้งาน กรุณาติดต่อผู้ดูแลระบบ");
    return { token: "supabase-auth", user: { ...user, positionId: user.position_id, roleId: user.role_id } };
  },
  logout: async () => { return null; },
  bootstrap: async () => {
    // ดึงข้อมูลทั้งหมดจาก Supabase มาแสดงบนหน้าเว็บ
    const [
      { data: sets }, { data: depts }, { data: roles }, { data: pos },
      { data: users }, { data: cats }, { data: docs }, { data: vers }, { data: logs }, { data: deptReqs }
    ] = await Promise.all([
      supabase.from('settings').select('*').limit(1).maybeSingle(),
      supabase.from('departments').select('*'),
      supabase.from('roles').select('*'),
      supabase.from('positions').select('*'),
      supabase.from('users').select('*'),
      supabase.from('categories').select('*'),
      supabase.from('documents').select('*'),
      supabase.from('document_versions').select('*'),
      supabase.from('activity_logs').select('*').order('at', { ascending: false }).limit(500),
      supabase.from('department_requests').select('*')
    ]);

    return {
      version: 2,
      settings: sets
        ? { orgName: sets.org_name, systemName: sets.system_name, address: sets.address ?? "", contact: sets.contact ?? "", reviewWarnDays: sets.review_warn_days, autoBackupDays: sets.auto_backup_days }
        : { orgName: "บริษัท", systemName: "ระบบจัดการเอกสาร", reviewWarnDays: 30, autoBackupDays: 1 },
      departments: (depts || []).map(d => d.name),
      roles: normalizeRoles(roles || []),
      positions: (pos || []).map(p => ({ ...p, roleId: p.role_id, categoryAccess: p.category_access })),
      users: (users || []).map(u => ({ ...u, positionId: u.position_id, roleId: u.role_id, passwordHash: u.password_hash, lastLoginAt: u.last_login_at, pendingRole: u.pending_role ?? null, mustChangePassword: !!u.must_change_password })),
      categories: (cats || []).map(c => ({ ...c, codePrefix: c.code_prefix, userPermissions: c.user_permissions, pendingAccess: c.pending_access ?? [], confidential: !!c.confidential })),
      documents: (docs || []).map(d => ({
        ...d, categoryId: d.category_id, ownerId: d.owner_id, reviewDate: d.review_date ?? "",
        createdAt: d.created_at ?? "", createdBy: d.created_by ?? d.owner_id, updatedAt: d.updated_at ?? d.created_at ?? "",
        status: d.status ?? "approved", pendingChanges: d.pending_changes ?? null, review: d.review ?? null, archive: d.archive ?? null, pendingShare: d.pending_share ?? null,
        // ฐานข้อมูลไม่รับประกันลำดับแถว จึงต้องเรียงเวอร์ชันเอง ไม่อย่างนั้นเวอร์ชันปัจจุบันจะไม่เปลี่ยน
        versions: sortVersions((vers || []).filter(v => v.document_id === d.id).map(v => ({
          version: Number(v.version), fileName: v.file_name, fileType: v.file_type, fileSize: v.file_size,
          uploadedAt: v.uploaded_at, uploadedBy: v.uploaded_by, blobKey: v.blob_key, note: v.note,
          status: v.status ?? "approved", reviewedBy: v.reviewed_by ?? null, reviewedAt: v.reviewed_at ?? null, reviewNote: v.review_note ?? ""
        })))
      })),
      activityLogs: (logs || []).map(l => ({ ...l, userId: l.user_id, userName: l.user_name })),
      notifications: [],
      departmentRequests: (deptReqs || []).map(r => ({ ...(r.data || {}), id: r.id, name: r.name, status: r.status, by: r.requested_by, at: r.requested_at, reviewNote: r.review_note ?? "", reviewedBy: r.reviewed_by ?? null, reviewedAt: r.reviewed_at ?? null }))
    };
  },
  changePassword: async (currentPassword, password) => {
    const userId = sessionStorage.getItem(SESSION_KEY);
    const user = unwrap(await supabase.from('users').select('password_hash').eq('id', userId).single());
    if (!(await getBcrypt()?.compare(currentPassword, user.password_hash))) {
      throw new ApiError(422, "รหัสผ่านปัจจุบันไม่ถูกต้อง");
    }
    unwrap(await supabase.from('users').update({ password_hash: await hashPassword(password), must_change_password: false }).eq('id', userId));
  },
  documents: {
    create: async (doc, file) => {
      unwrap(await supabase.from('documents').insert({ id: doc.id, ...documentRow(doc), created_by: doc.createdBy }));
      // เวอร์ชันแรกพร้อมไฟล์ ต้องบันทึกด้วย ไม่อย่างนั้นเอกสารจะไม่มีไฟล์ให้เปิดดู/ดาวน์โหลด
      try {
        await api.documents.addVersion(doc.id, doc.versions[0], file);
      } catch (err) {
        await supabase.from('documents').delete().eq('id', doc.id);
        throw err;
      }
    },
    update: async (doc) => {
      unwrap(await supabase.from('documents').update(documentRow(doc)).eq('id', doc.id));
    },
    addVersion: async (id, version, file) => {
      if (file) {
        const { error } = await supabase.storage.from('documents').upload(version.blobKey, file, { contentType: fileMime(file), upsert: false });
        if (error) throw new ApiError(error.statusCode ?? 500, `อัปโหลดไฟล์ไม่สำเร็จ (${error.message})`);
      }
      const { error } = await supabase.from('document_versions').insert({ document_id: id, ...versionRow(version) });
      if (error) {
        // ไม่ทิ้งไฟล์กำพร้าไว้ใน Storage ถ้าบันทึกข้อมูลเวอร์ชันไม่สำเร็จ
        if (file) await supabase.storage.from('documents').remove([version.blobKey]);
        throw new ApiError(error.status ?? 500, `บันทึกเวอร์ชัน v${version.version} ไม่สำเร็จ (${error.message})`);
      }
    },
    // ใช้ blob_key ระบุแถว เพราะเวอร์ชันที่ไม่อนุมัติอาจมีเลขซ้ำกับเวอร์ชันที่ส่งใหม่
    updateVersion: async (version) => {
      unwrap(await supabase.from('document_versions').update(versionRow(version)).eq('blob_key', version.blobKey));
    },
    remove: async (doc) => {
      unwrap(await supabase.from('document_versions').delete().eq('document_id', doc.id));
      unwrap(await supabase.from('documents').delete().eq('id', doc.id));
      const keys = doc.versions.map((v) => v.blobKey).filter(Boolean);
      if (keys.length) await supabase.storage.from('documents').remove(keys);
    },
    // นำเข้าหลายไฟล์: files เรียงตรงกับ docs
    import: async (docs, files) => {
      for (const [i, doc] of docs.entries()) await api.documents.create(doc, files[i]);
    },
    file: async (id, version) => {
      const { data: vInfo } = await supabase.from('document_versions').select('blob_key').eq('document_id', id).eq('version', version).single();
      if (vInfo && vInfo.blob_key) {
        const { data } = await supabase.storage.from('documents').download(vInfo.blob_key);
        return data; // ส่งคืนไฟล์ Blob เพื่อดาวน์โหลด
      }
      return null;
    }
  },
  categories: {
    create: async (c) => unwrap(await supabase.from('categories').insert({ id: c.id, name: c.name, code_prefix: c.codePrefix, icon: c.icon, color: c.color, department: c.department, description: c.description, user_permissions: c.userPermissions ?? {}, pending_access: c.pendingAccess ?? [], confidential: !!c.confidential })),
    update: async (c) => unwrap(await supabase.from('categories').update({ name: c.name, code_prefix: c.codePrefix, icon: c.icon, color: c.color, department: c.department, description: c.description, user_permissions: c.userPermissions ?? {}, pending_access: c.pendingAccess ?? [], confidential: !!c.confidential }).eq('id', c.id)),
    remove: async (id) => unwrap(await supabase.from('categories').delete().eq('id', id)),
    // level ว่าง = ลบสิทธิ์รายบุคคล กลับไปใช้ค่าตามบทบาท/แผนก
    setUserAccess: async (id, userId, level) => {
      const row = unwrap(await supabase.from('categories').select('user_permissions').eq('id', id).single());
      const perms = { ...(row.user_permissions ?? {}) };
      if (level) perms[userId] = level;
      else delete perms[userId];
      unwrap(await supabase.from('categories').update({ user_permissions: perms }).eq('id', id));
    }
  },
  users: {
    create: async (u, password) => unwrap(await supabase.from('users').insert({ ...userRow(u), id: u.id, password_hash: await hashPassword(password) })),
    // ส่ง password มาเฉพาะตอนรีเซ็ตรหัสผ่าน ไม่อย่างนั้นคงรหัสผ่านเดิมไว้
    update: async (u, password) => unwrap(await supabase.from('users').update({ ...userRow(u), ...(password ? { password_hash: await hashPassword(password) } : {}) }).eq('id', u.id)),
    // บัญชีหัวหน้าที่ขอมาพร้อมคำขอสร้างแผนก: รหัสผ่านถูกเข้ารหัสไว้ตั้งแต่ตอนขอ (ไม่เก็บรหัสจริง)
    createWithHash: async (u) => unwrap(await supabase.from('users').insert({ ...userRow(u), id: u.id, password_hash: u.passwordHash })),
    remove: async (id) => unwrap(await supabase.from('users').delete().eq('id', id)),
    import: async (users) => {
      const rows = [];
      for (const u of users) rows.push({ ...userRow(u), id: u.id, password_hash: await hashPassword(u.password) });
      unwrap(await supabase.from('users').insert(rows));
    }
  },
  positions: {
    create: async (p) => unwrap(await supabase.from('positions').insert({ id: p.id, name: p.name, role_id: p.roleId, department: p.department, description: p.description, category_access: p.categoryAccess ?? {} })),
    update: async (p) => unwrap(await supabase.from('positions').update({ name: p.name, role_id: p.roleId, department: p.department, description: p.description, category_access: p.categoryAccess ?? {} }).eq('id', p.id)),
    remove: async (id) => unwrap(await supabase.from('positions').delete().eq('id', id))
  },
  departments: {
    // คำขอสร้างแผนก: รายละเอียดทั้งหมด (ตำแหน่งหัวหน้า สิทธิ์ข้ามแผนก ฯลฯ) เก็บใน data
    request: async (r) => {
      const { id, name, status, by, at, ...data } = r;
      unwrap(await supabase.from('department_requests').insert({ id, name, status, requested_by: by, requested_at: at, data }));
    },
    decide: async (r) => unwrap(await supabase.from('department_requests').update({ status: r.status, review_note: r.reviewNote ?? "", reviewed_by: r.reviewedBy ?? null, reviewed_at: r.reviewedAt ?? null }).eq('id', r.id)),
    cancel: async (id) => unwrap(await supabase.from('department_requests').delete().eq('id', id)),
    // เรียกหลังผู้บริหารอนุมัติเท่านั้น: เพิ่มแผนกเข้ารายการแผนกของระบบ
    create: async (name) => unwrap(await supabase.from('departments').insert({ name })),
  },
  roles: {
    updatePermissions: async (id, permissions) => unwrap(await supabase.from('roles').update({ permissions }).eq('id', id))
  },
  settings: {
    update: async (s) => unwrap(await supabase.from('settings').update({ org_name: s.orgName, system_name: s.systemName, address: s.address, contact: s.contact, review_warn_days: s.reviewWarnDays, auto_backup_days: s.autoBackupDays }).eq('id', 1))
  },
  // การแจ้งเตือนคำนวณจากวันตรวจทานในเบราว์เซอร์ ไม่มีตารางในฐานข้อมูล
  notifications: { markRead: async () => {} },
  logs: {
    record: async (entries) => {
      const formatted = entries.map(e => ({ id: e.id, user_id: e.userId, username: e.username, user_name: e.userName, action: e.action, target: e.target, detail: e.detail, location: e.location, at: e.at }));
      unwrap(await supabase.from('activity_logs').insert(formatted));
    }
  }
};

// แปลงเอกสาร/เวอร์ชันเป็นคอลัมน์ของตาราง documents / document_versions
const documentRow = (doc) => ({
  code: doc.code, name: doc.name, category_id: doc.categoryId, owner_id: doc.ownerId, review_date: doc.reviewDate,
  description: doc.description, access: doc.access, updated_at: doc.updatedAt || nowISO(),
  status: docStatus(doc), pending_changes: doc.pendingChanges ?? null, review: doc.review ?? null, archive: doc.archive ?? null, pending_share: doc.pendingShare ?? null,
});

const versionRow = (v) => ({
  version: v.version, file_name: v.fileName, file_type: v.fileType, file_size: v.fileSize,
  blob_key: v.blobKey, uploaded_by: v.uploadedBy, note: v.note,
  status: versionStatus(v), reviewed_by: v.reviewedBy ?? null, reviewed_at: v.reviewedAt ?? null, review_note: v.reviewNote ?? "",
});

// แปลงข้อมูลผู้ใช้เป็นคอลัมน์ของตาราง users (ไม่รวมรหัสผ่าน)
const userRow = (u) => ({
  username: u.username, name: u.name, position_id: u.positionId || null, role_id: u.roleId, department: u.department, active: u.active,
  pending_role: u.pendingRole ?? null,
  must_change_password: !!u.mustChangePassword,
});

async function hashPassword(password) {
  const bcrypt = getBcrypt();
  if (!bcrypt) throw new ApiError(500, "ไม่สามารถโหลดโมดูลเข้ารหัสได้");
  return bcrypt.hash(password, 10);
}

const userPayload = (u) => ({
  id: u.id,
  username: u.username,
  name: u.name,
  positionId: u.positionId ?? "",
  roleId: u.roleId,
  department: u.department,
  active: u.active,
  pendingRole: u.pendingRole ?? null,
  mustChangePassword: !!u.mustChangePassword,
});

// ฐานข้อมูลว่างสำหรับโหมด API ก่อนโหลดข้อมูลจากเซิร์ฟเวอร์
const emptyDb = () => ({
  version: DB_VERSION,
  departments: DEPARTMENTS,
  settings: { ...DEFAULT_SETTINGS },
  users: [],
  roles: [],
  positions: [],
  categories: [],
  documents: [],
  activityLogs: [],
  notifications: [],
  departmentRequests: [],
});

const fromServer = (data) => finalizeDb({ ...emptyDb(), ...data, settings: { ...DEFAULT_SETTINGS, ...data.settings } });

// ---------------------------------------------------------------------------
// Hash Router
// ---------------------------------------------------------------------------

function parseHash() {
  const raw = window.location.hash.replace(/^#\/?/, "");
  const [path, query = ""] = raw.split("?");
  return { page: path || "dashboard", params: Object.fromEntries(new URLSearchParams(query)) };
}

function navigate(page, params = {}) {
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== ""));
  const query = new URLSearchParams(clean).toString();
  window.location.hash = `/${page}${query ? `?${query}` : ""}`;
}

function useHashRoute() {
  const [route, setRoute] = useState(parseHash);
  useEffect(() => {
    const onChange = () => setRoute(parseHash());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

function useDismiss(open, close) {
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const handler = (e) => {
      if (ref.current && !ref.current.contains(e.target)) close();
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open, close]);
  return ref;
}

// ---------------------------------------------------------------------------
// แอปพลิเคชันหลัก
// ---------------------------------------------------------------------------

export default function App() {
  const [db, setDb] = useState(() => (USE_API ? emptyDb() : loadDb()));
  const [sessionUserId, setSessionUserId] = useState(() => sessionStorage.getItem(SESSION_KEY));
  const [loading, setLoading] = useState(() => USE_API && !!sessionStorage.getItem(TOKEN_KEY));
  const [toasts, setToasts] = useState([]);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const route = useHashRoute();

  const endSession = useCallback(() => {
    sessionStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
    setSessionUserId(null);
  }, []);

  // โหมด API: โหลดข้อมูลจากเซิร์ฟเวอร์เมื่อเปิดหน้าเว็บโดยยังมี token อยู่
  useEffect(() => {
    if (!loading) return;
    api
      .bootstrap()
      .then((data) => setDb(fromServer(data)))
      .catch((err) => {
        console.error(err);
        endSession();
      })
      .finally(() => setLoading(false));
  }, [loading, endSession]);

  useEffect(() => {
    if (USE_API) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
    } catch (err) {
      console.error("บันทึกฐานข้อมูลไม่สำเร็จ", err);
    }
  }, [db]);

  const commit = useCallback((updater) => setDb((prev) => finalizeDb(updater(prev))), []);

  const notify = useCallback((msg, type = "success") => {
    const id = uid();
    setToasts((t) => [...t, { id, msg, type }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4000);
  }, []);

  // ส่งการเปลี่ยนแปลงไปยัง Backend (โหมดสาธิตจะไม่ทำอะไร) — หน้าจออัปเดตทันที
  // ถ้าเซิร์ฟเวอร์ปฏิเสธ จะแจ้งเตือนและโหลดข้อมูลจริงจากเซิร์ฟเวอร์กลับมาแทน
  const remote = useCallback(
    (call) => {
      if (!USE_API) return Promise.resolve(null);
      return call().catch((err) => {
        console.error(err);
        if (err.status === 401) {
          endSession();
          notify("หมดเวลาการใช้งาน กรุณาเข้าสู่ระบบใหม่", "danger");
          return null;
        }
        notify(`บันทึกไปยังเซิร์ฟเวอร์ไม่สำเร็จ: ${err.message}`, "danger");
        api.bootstrap().then((data) => setDb(fromServer(data)), console.error);
        return null;
      });
    },
    [notify, endSession],
  );
  const recordRemote = (entries) => remote(() => api.logs.record(entries));

  // เหมือน remote แต่รอผลก่อน: คืน null เมื่อสำเร็จ หรือข้อความผิดพลาด เพื่อให้ฟอร์มแจ้งผู้ใช้ได้ตรงตามจริง
  const persist = useCallback(
    async (call) => {
      if (!USE_API) return null;
      try {
        await call();
        return null;
      } catch (err) {
        console.error(err);
        if (err.status === 401) endSession();
        return err.message || "บันทึกไปยังเซิร์ฟเวอร์ไม่สำเร็จ";
      }
    },
    [endSession],
  );

  const currentUser = db.users.find((u) => u.id === sessionUserId && u.active) ?? null;
  const role = currentUser ? db.roles.find((r) => r.id === currentUser.roleId) : null;
  const pageLabel = ROUTES[route.page]?.label ?? "หน้าเข้าสู่ระบบ";

  const can = (perm) => roleHas(db, currentUser, perm);
  const accessOf = (category) => effectiveAccess(db, currentUser, category);
  const accessOfDoc = (doc) => documentAccess(db, currentUser, doc);
  const canApprove = (doc) => canApproveDoc(db, currentUser, doc);
  const canSubmit = (doc) => canSubmitDoc(db, currentUser, doc);
  const log = (action, target, detail) => createLog(currentUser, action, target, detail, pageLabel);

  const handleLogin = async (username, password) => {
    if (USE_API) {
      try {
        const { token, user } = await api.login(username.trim(), password);
        api.logs.record([createLog({ ...user, name: user.name }, "LOGIN", user.username, "", "หน้าเข้าสู่ระบบ")]).catch(console.error);
        sessionStorage.setItem(TOKEN_KEY, token);
        setDb(fromServer(await api.bootstrap()));
        sessionStorage.setItem(SESSION_KEY, user.id);
        setSessionUserId(user.id);
        navigate("dashboard");
        return null;
      } catch (err) {
        console.error(err);
        if (err instanceof ApiError && [401, 403].includes(err.status)) {
          api.logs.record([createLog(null, "LOGIN_FAILED", username.trim(), err.message, "หน้าเข้าสู่ระบบ")]).catch(console.error);
        }
        if (err instanceof ApiError && [401, 403, 422].includes(err.status)) return err.message;
        return "ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้ กรุณาลองใหม่";
      }
    }
    const bcrypt = getBcrypt();
    if (!bcrypt) return "ไม่สามารถโหลดโมดูลเข้ารหัสได้ กรุณาตรวจสอบการเชื่อมต่ออินเทอร์เน็ตแล้วลองใหม่";
    const user = db.users.find((u) => u.username.toLowerCase() === username.trim().toLowerCase());
    const ok = user ? await bcrypt.compare(password, user.passwordHash) : false;
    if (!ok || !user.active) {
      const reason = ok ? "บัญชีถูกปิดการใช้งาน" : "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง";
      const entry = createLog(user ?? null, "LOGIN_FAILED", username.trim(), reason, "หน้าเข้าสู่ระบบ");
      commit((d) => addLogs(d, entry));
      return ok ? "บัญชีนี้ถูกปิดการใช้งาน กรุณาติดต่อผู้ดูแลระบบ" : reason;
    }
    const at = nowISO();
    const entry = createLog(user, "LOGIN", user.username, "", "หน้าเข้าสู่ระบบ");
    commit((d) => addLogs({ ...d, users: d.users.map((u) => (u.id === user.id ? { ...u, lastLoginAt: at } : u)) }, entry));
    createAutoBackup(db);
    sessionStorage.setItem(SESSION_KEY, user.id);
    setSessionUserId(user.id);
    navigate("dashboard");
    return null;
  };

  const handleLogout = () => {
    const entry = log("LOGOUT", currentUser.username);
    commit((d) => addLogs(d, entry));
    remote(() => api.logout()).finally(endSession);
    setSidebarOpen(false);
  };

  const openDocument = (doc) => {
   const entry = log("DOC_VIEW", `${doc.code} ${doc.name}`, `v${currentVersion(doc)?.version || "-"}`);
    commit((d) => addLogs(d, entry));
    recordRemote([entry]);
    navigate("documents", { ...(route.page === "documents" ? route.params : {}), view: doc.id });
  };

  const downloadDocument = async (doc, version = currentVersion(doc)) => {
    if (!hasAccess(accessOfDoc(doc), "download")) {
      notify("คุณไม่มีสิทธิ์ดาวน์โหลดเอกสารนี้", "danger");
      return;
    }
    try {
      let blob = version.blobKey ? await fileStore.get(version.blobKey) : null;
      if (!blob && USE_API) blob = await api.documents.file(doc.id, version.version);
      let filename = version.fileName;
      if (!blob) {
        // เอกสารตัวอย่างไม่มีไฟล์จริง จึงสร้างไฟล์ข้อความสรุปข้อมูลแทน
        blob = new Blob(
          [`เอกสารตัวอย่าง (ข้อมูลจำลอง)\nรหัส: ${doc.code}\nชื่อ: ${doc.name}\nเวอร์ชัน: ${version.version}\nรายละเอียด: ${doc.description}\n`],
          { type: "text/plain;charset=utf-8" },
        );
        filename = `${version.fileName}.txt`;
      }
      saveBlob(blob, filename);
      const entry = log("DOC_DOWNLOAD", `${doc.code} ${doc.name}`, `v${version.version} · ${version.fileName}`);
      commit((d) => addLogs(d, entry));
     recordRemote([entry]);
    } catch (err) {
      console.error(err);
      notify("ดาวน์โหลดไม่สำเร็จ", "danger");
    }
  };

  const toastStack = (
    <div className="toast-stack d-flex flex-column gap-2">
      {toasts.map((t) => (
        <div key={t.id} className={`toast show align-items-center text-bg-${t.type} border-0`} role="alert">
          <div className="d-flex">
            <div className="toast-body">{t.msg}</div>
            <button
              type="button"
              className="btn-close btn-close-white me-2 m-auto"
              aria-label="ปิด"
              onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}
            />
          </div>
        </div>
      ))}
    </div>
  );

  if (loading) {
    return (
      <div className="d-flex align-items-center justify-content-center" style={{ minHeight: "100svh" }}>
        <div className="spinner-border text-secondary" role="status" />
        <span className="ms-2 text-secondary">กำลังโหลดข้อมูลจากเซิร์ฟเวอร์...</span>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <>
        <LoginPage onLogin={handleLogin} />
        {toastStack}
      </>
    );
  }

  const ctx = {
    db,
    user: currentUser,
    role,
    route,
    can,
    accessOf,
    accessOfDoc,
    canApprove,
    canSubmit,
    commit,
    remote,
    persist,
    recordRemote,
    notify,
    log,
    openDocument,
    downloadDocument,
  };

  if (currentUser.mustChangePassword) {
    return (
      <>
        <div className="login-page" />
        <ChangePasswordModal ctx={ctx} forced onLogout={handleLogout} onClose={() => {}} />
        {toastStack}
      </>
    );
  }

  const routeDef = ROUTES[route.page];
  let page;
  if (!routeDef) {
    page = <ErrorState code="404" title="ไม่พบหน้าที่ต้องการ" />;
  } else if (!can(routeDef.perm)) {
    page = <ErrorState code="403" title="คุณไม่มีสิทธิ์เข้าถึงหน้านี้" />;
  } else {
    const pages = {
      dashboard: DashboardPage,
      documents: DocumentsPage,
      approvals: ApprovalsPage,
      departments: DepartmentsPage,
      categories: CategoriesPage,
      users: UsersPage,
      positions: PositionsPage,
      access: AccessPage,
      logs: LogsPage,
      reports: ReportsPage,
      settings: SettingsPage,
    };
    const Page = pages[route.page];
    page = <Page ctx={ctx} />;
  }

  return (
    <>
      <TopBar ctx={ctx} onLogout={handleLogout} onToggleSidebar={() => setSidebarOpen((o) => !o)} />
      <div className="app-body">
        {sidebarOpen && <div className="sidebar-backdrop d-lg-none" onClick={() => setSidebarOpen(false)} />}
        <Sidebar ctx={ctx} open={sidebarOpen} onNavigate={() => setSidebarOpen(false)} />
        <main className="app-main">{page}</main>
      </div>
      {toastStack}
    </>
  );
}

// ---------------------------------------------------------------------------
// ส่วนประกอบทั่วไป
// ---------------------------------------------------------------------------

function Modal({ title, onClose, children, footer, size }) {
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    document.body.classList.add("modal-open");
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.classList.remove("modal-open");
    };
  }, [onClose]);

  return (
    <>
      <div className="modal-backdrop-fdms" />
      <div
        className="modal d-block"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      >
        <div className={`modal-dialog modal-dialog-centered modal-dialog-scrollable ${size ? `modal-${size}` : ""}`}>
          <div className="modal-content">
            <div className="modal-header">
              <h5 className="modal-title">{title}</h5>
              <button type="button" className="btn-close" aria-label="ปิด" onClick={onClose} />
            </div>
            <div className="modal-body">{children}</div>
            {footer && <div className="modal-footer">{footer}</div>}
          </div>
        </div>
      </div>
    </>
  );
}

function ConfirmModal({ title, message, confirmLabel = "ยืนยัน", danger = true, onConfirm, onClose }) {
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-light" onClick={onClose}>
            ยกเลิก
          </button>
          <button type="button" className={`btn ${danger ? "btn-danger" : "btn-primary"}`} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </>
      }
    >
      {message}
    </Modal>
  );
}

function PageHeader({ icon, title, subtitle, actions }) {
  return (
    <div className="d-flex flex-wrap align-items-start justify-content-between gap-3 mb-4">
      <div className="min-w-0">
        <h1 className="h4 fw-semibold mb-1">
          <i className={`bi ${icon} me-2`} />
          {title}
        </h1>
        {subtitle && <p className="text-secondary mb-0 small">{subtitle}</p>}
      </div>
      {actions && <div className="d-flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

function ErrorState({ code, title }) {
  return (
    <div className="text-center py-5">
      <div className="display-4 fw-bold text-secondary">{code}</div>
      <h2 className="h5 mt-2">{title}</h2>
      <button type="button" className="btn btn-outline-secondary mt-3" onClick={() => navigate("dashboard")}>
        กลับหน้าแรก
      </button>
    </div>
  );
}

function AccessBadge({ level }) {
  const cfg = ACCESS_LEVELS[level];
  return (
    <span className={`badge text-bg-${cfg.badge}`}>
      <i className={`bi ${cfg.icon} me-1`} />
      {cfg.label}
    </span>
  );
}

function ReviewBadge({ reviewDate, warnDays }) {
  const status = reviewStatus(reviewDate, warnDays);
  return (
    <span className={`badge text-bg-${REVIEW_STATUS[status].badge}`}>
      {status === "ok" || status === "none" ? REVIEW_STATUS[status].label : reviewText(reviewDate)}
    </span>
  );
}

function FileIcon({ type }) {
  return <i className={`bi ${FILE_ICONS[type] ?? "bi-file-earmark text-secondary"} fs-5`} />;
}

// ประเภทไฟล์ที่อัปโหลดได้ แสดงตรงจุดอัปโหลดทุกจุดใน Flow เอกสาร
function FileTypeHint({ perFile = false }) {
  return (
    <div className="small text-secondary mt-1">
      <div className="d-flex flex-wrap justify-content-center gap-1 mb-1">
        {Object.entries(FILE_TYPES).map(([ext, t]) => (
          <span key={ext} className="badge text-bg-light border fw-normal" title={t.mime}>
            <i className={`bi ${FILE_ICONS[ext]} me-1`} />.{ext} · {t.label}
          </span>
        ))}
      </div>
      ขนาดไม่เกิน {MAX_FILE_SIZE_LABEL}
      {perFile ? " ต่อไฟล์" : ""} · ดูตัวอย่างบนหน้าเว็บได้เฉพาะ PDF ไฟล์ Word/Excel ต้องดาวน์โหลดเพื่อเปิด
    </div>
  );
}

// Flow เอกสาร: พนักงานอัปโหลด/แก้ไข → หัวหน้าแผนกอนุมัติ → เผยแพร่เป็นเวอร์ชันปัจจุบัน
function UploadFlow({ autoApprove, approvers = [] }) {
  const steps = [
    ["bi-cloud-upload", "1. พนักงานอัปโหลด/แก้ไข", ALLOWED_EXTENSIONS.map((x) => "." + x).join(" ")],
    ["bi-hourglass-split", "2. รอหัวหน้าแผนกอนุมัติ", "ผู้อื่นยังไม่เห็นการเปลี่ยนแปลง"],
    ["bi-check-circle", "3. อนุมัติแล้วเผยแพร่", "เลขเวอร์ชันเพิ่มขึ้นอัตโนมัติ"],
  ];
  return (
    <div className="border rounded-3 p-2 mb-3 small bg-light">
      <div className="d-flex flex-wrap gap-2">
        {steps.map(([icon, title, sub], i) => (
          <div key={title} className={`flex-fill d-flex gap-2 align-items-start ${autoApprove && i === 1 ? "opacity-50" : ""}`} style={{ minWidth: 160 }}>
            <i className={`bi ${icon} fs-5`} />
            <div>
              <div className="fw-semibold">{title}</div>
              <div className="text-secondary">{sub}</div>
            </div>
          </div>
        ))}
      </div>
      <div className={`mt-2 ${autoApprove ? "text-success" : "text-warning-emphasis"}`}>
        <i className={`bi ${autoApprove ? "bi-person-check" : "bi-info-circle"} me-1`} />
        {autoApprove
          ? "คุณเป็นหัวหน้าที่อนุมัติเอกสารนี้ได้ บันทึกแล้วมีผลทันที"
          : approvers.length
            ? `บันทึกแล้วจะส่งให้ ${approvers.map((a) => a.name).join(", ")} อนุมัติก่อนเผยแพร่ (จะขึ้นแจ้งเตือนที่ผู้อนุมัติ)`
            : "ยังไม่มีผู้อนุมัติเอกสารหมวดหมู่นี้ — ติดต่อผู้ดูแลระบบ"}
      </div>
    </div>
  );
}

function ApprovalBadge({ status, className = "" }) {
  const cfg = APPROVAL_STATUS[status] ?? APPROVAL_STATUS.approved;
  return (
    <span className={`badge text-bg-${cfg.badge} fw-normal ${className}`}>
      <i className={`bi ${cfg.icon} me-1`} />
      {cfg.label}
    </span>
  );
}

// แสดงเฉพาะสถานะที่ต้องสนใจ: เอกสารใหม่รออนุมัติ/ไม่ผ่าน, มีไฟล์ใหม่หรือคำขอแก้ไขรออนุมัติ
function DocStatusBadges({ doc, className = "" }) {
  if (docStatus(doc) !== "approved") return <ApprovalBadge status={docStatus(doc)} className={className} />;
  const pv = pendingVersion(doc);
  return (
    <>
      {doc.pendingShare && (
        <span className={`badge text-bg-info fw-normal ${className}`}>
          <i className="bi bi-share me-1" />
          รออนุมัติแชร์ข้ามแผนก
        </span>
      )}
      {pv && (
        <span className={`badge text-bg-warning fw-normal ${className}`}>
          <i className="bi bi-hourglass-split me-1" />v{pv.version} รออนุมัติ
        </span>
      )}
      {doc.pendingChanges && !pv && (
        <span className={`badge text-bg-warning fw-normal ${className}`}>
          <i className="bi bi-pencil me-1" />
          คำขอแก้ไขรออนุมัติ
        </span>
      )}
    </>
  );
}

function EmptyRow({ colSpan, text }) {
  return (
    <tr>
      <td colSpan={colSpan} className="text-center text-secondary py-4">
        {text}
      </td>
    </tr>
  );
}

function StatCard({ icon, color, label, value, onClick }) {
  return (
    <div className="col-6 col-xl-3">
      <div
        className={`card stat-card shadow-sm h-100 ${onClick ? "cursor-pointer" : ""}`}
        role={onClick ? "button" : undefined}
        onClick={onClick}
      >
        <div className="card-body d-flex align-items-center gap-3">
          <span className={`stat-icon bg-${color}-subtle text-${color}`}>
            <i className={`bi ${icon}`} />
          </span>
          <div className="min-w-0">
            <div className="small text-secondary text-truncate">{label}</div>
            <div className="fs-4 fw-semibold">{value}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function ExportButtons({ onExcel, onPdf }) {
  return (
    <>
      <button type="button" className="btn btn-outline-success" onClick={onExcel}>
        <i className="bi bi-file-earmark-excel me-1" />
        Excel
      </button>
      <button type="button" className="btn btn-outline-danger" onClick={onPdf}>
        <i className="bi bi-file-earmark-pdf me-1" />
        PDF
      </button>
    </>
  );
}

// ---------------------------------------------------------------------------
// 3.1 ระบบยืนยันตัวตน (Authentication)
// ---------------------------------------------------------------------------

// สันแฟ้มบนชั้นวางในหน้าเข้าสู่ระบบ: [สี, ความสูง, คลาสเพิ่มเติม]
const LOGIN_SHELVES = [
  [["#76ABAE", 210], ["#303841", 250], ["#FF5722", 190], ["#EFE8DD", 230], ["#76ABAE", 260], ["#303841", 200], ["#FF5722", 240], ["#EFE8DD", 180], ["#76ABAE", 220, "lean"]],
  [["#FF5722", 170], ["#EFE8DD", 200], ["#303841", 160], ["#76ABAE", 190], ["#FF5722", 180, "lean"], ["#EFE8DD", 200, "gap"], ["#303841", 175]],
];

function LoginPage({ onLogin }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError("กรุณากรอกชื่อผู้ใช้และรหัสผ่าน");
      return;
    }
    setError("");
    setBusy(true);
    const message = await onLogin(username, password);
    setBusy(false);
    if (message) setError(message);
  };

  return (
    <div className="login-page">
      {/* แสงสีด้านหลังให้กระจก (glass) มีสีสะท้อน */}
      <span className="login-blob blob-a" aria-hidden="true" />
      <span className="login-blob blob-b" aria-hidden="true" />
      <span className="login-blob blob-c" aria-hidden="true" />
      <span className="login-blob blob-d" aria-hidden="true" />

      <div className="login-card">
        <section className="login-art" aria-hidden="true">
          <svg className="login-contour" viewBox="0 0 400 400" preserveAspectRatio="none">
            <path d="M-20 60 C 60 20, 120 110, 60 170 S -40 220, -20 300" />
            <path d="M-20 40 C 80 0, 150 110, 80 190 S -30 250, -20 330" />
            <path d="M-20 20 C 100 -20, 180 110, 100 210 S -20 280, -20 360" />
            <path d="M420 250 C 340 230, 300 300, 340 350 S 430 380, 420 420" />
            <path d="M420 220 C 320 200, 270 300, 320 365 S 430 400, 420 440" />
            <path d="M420 190 C 300 170, 240 300, 300 380 S 430 420, 420 460" />
          </svg>
          <i className="login-deco plus p1" />
          <i className="login-deco plus p2" />
          <i className="login-deco ring r1" />
          <i className="login-deco ring r2" />
          <span className="login-dots" />

          <div className="login-shelves">
            {LOGIN_SHELVES.map((shelf, i) => (
              <div className="login-shelf" key={i}>
                {shelf.map(([color, height, extra], j) => (
                  <span key={j} className={`login-spine ${extra ?? ""}`} style={{ background: color, height }} />
                ))}
              </div>
            ))}
          </div>
          <div className="login-caption">
            <h1>เว็บแอปพลิเคชันจัดเก็บเอกสารและควบคุมการเข้าถึงตามบทบาทและโครงสร้างการบริหารงาน</h1>
            <p>Web Application for Document Storage and Access Control Based on Roles and Organizational Structure</p>
          </div>
        </section>

        <main className="login-main">
          <form className="login-form" onSubmit={submit} noValidate>
            <div className="login-brand">
              <i className="bi bi-archive" /> FDMS
            </div>
            <h2>เข้าสู่ระบบ</h2>
            <label className="form-label" htmlFor="login-username">
              ชื่อผู้ใช้
            </label>
            <div className="login-field">
              <i className="bi bi-person-fill login-field-icon" aria-hidden="true" />
              <input
                id="login-username"
                className="login-input"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="กรอกชื่อผู้ใช้"
                autoFocus
              />
            </div>
            <label className="form-label" htmlFor="login-password">
              รหัสผ่าน
            </label>
            <div className="login-field login-password">
              <i className="bi bi-lock-fill login-field-icon" aria-hidden="true" />
              <input
                id="login-password"
                type={showPassword ? "text" : "password"}
                className="login-input"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="กรอกรหัสผ่าน"
              />
              <button
                type="button"
                className="login-eye"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "ซ่อนรหัสผ่าน" : "แสดงรหัสผ่าน"}
              >
                <i className={`bi ${showPassword ? "bi-eye-slash" : "bi-eye"}`} />
              </button>
            </div>
            {error && (
              <div className="alert alert-danger py-2 small mb-0">
                <i className="bi bi-exclamation-triangle me-1" />
                {error}
              </div>
            )}
            <button type="submit" className="btn-login" disabled={busy}>
              {busy && <span className="spinner-border spinner-border-sm me-2" />}
              เข้าสู่ระบบ
            </button>
            <p className="login-help">ยังไม่มีบัญชี? ติดต่อผู้ดูแลระบบ (ฝ่าย IT)</p>
          </form>
        </main>
      </div>
    </div>
  );
}

function ChangePasswordModal({ ctx, onClose, forced = false, onLogout }) {
  const { user, commit, notify, log, recordRemote } = ctx;
  const [values, setValues] = useState({ current: "", next: "", confirm: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    const bcrypt = getBcrypt();
    if (!bcrypt) return setError("ไม่สามารถโหลดโมดูลเข้ารหัสได้");
    if (values.next.length < 8) return setError("รหัสผ่านใหม่ต้องมีอย่างน้อย 8 ตัวอักษร");
    if (values.next !== values.confirm) return setError("ยืนยันรหัสผ่านใหม่ไม่ตรงกัน");
    if (values.next === values.current) return setError("รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสผ่านเดิม");
    setBusy(true);
    if (USE_API) {
      // โหมด API: เซิร์ฟเวอร์ตรวจรหัสผ่านเดิมและเข้ารหัสรหัสผ่านใหม่เอง
      try {
        await api.changePassword(values.current, values.next);
        const entry = log("PASSWORD_CHANGE", user.username);
        commit((d) => addLogs({ ...d, users: d.users.map((u) => (u.id === user.id ? { ...u, mustChangePassword: false } : u)) }, entry));
        recordRemote([entry]);
        notify("เปลี่ยนรหัสผ่านสำเร็จ");
        onClose();
      } catch (err) {
        setBusy(false);
        setError(err.status === 422 ? err.message : "เชื่อมต่อเซิร์ฟเวอร์ไม่สำเร็จ");
      }
      return;
    }
    const ok = await bcrypt.compare(values.current, user.passwordHash);
    if (!ok) {
      setBusy(false);
      return setError("รหัสผ่านปัจจุบันไม่ถูกต้อง");
    }
    const passwordHash = await bcrypt.hash(values.next, 10);
    const entry = log("PASSWORD_CHANGE", user.username);
    commit((d) => addLogs({ ...d, users: d.users.map((u) => (u.id === user.id ? { ...u, passwordHash, mustChangePassword: false } : u)) }, entry));
    notify("เปลี่ยนรหัสผ่านสำเร็จ");
    onClose();
  };

  const field = (key, label, autoComplete) => (
    <div className="mb-3">
      <label className="form-label small">{label}</label>
      <input
        type="password"
        className="form-control"
        autoComplete={autoComplete}
        value={values[key]}
        onChange={(e) => setValues({ ...values, [key]: e.target.value })}
      />
    </div>
  );

  return (
    <Modal
      title={forced ? "ตั้งรหัสผ่านใหม่ก่อนเริ่มใช้งาน" : "เปลี่ยนรหัสผ่าน"}
      onClose={forced ? onLogout : onClose}
      footer={
        <>
          <button type="button" className="btn btn-light" onClick={forced ? onLogout : onClose}>
            {forced ? "ออกจากระบบ" : "ยกเลิก"}
          </button>
          <button type="submit" form="password-form" className="btn btn-dark" disabled={busy}>
            บันทึก
          </button>
        </>
      }
    >
      <form id="password-form" onSubmit={submit}>
        {forced && <div className="alert alert-warning small py-2">รหัสผ่านนี้ผู้ดูแลระบบตั้งให้ชั่วคราว กรุณาตั้งรหัสผ่านใหม่ที่มีแค่คุณรู้</div>}
        {field("current", forced ? "รหัสผ่านชั่วคราว" : "รหัสผ่านปัจจุบัน", "current-password")}
        {field("next", "รหัสผ่านใหม่ (อย่างน้อย 8 ตัวอักษร)", "new-password")}
        {field("confirm", "ยืนยันรหัสผ่านใหม่", "new-password")}
        {error && <div className="alert alert-danger py-2 small mb-0">{error}</div>}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// โครงหน้าจอ: แถบด้านบน เมนูด้านข้าง และการแจ้งเตือน
// ---------------------------------------------------------------------------

function visibleNotifications(ctx) {
  const { db, accessOfDoc } = ctx;
  return db.notifications
    .map((n) => {
      const doc = db.documents.find((d) => d.id === n.documentId);
      return doc && hasAccess(accessOfDoc(doc), "meta") ? { ...n, doc } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.doc.reviewDate.localeCompare(b.doc.reviewDate));
}

function NotificationBell({ ctx }) {
  const { user, commit, remote, openDocument } = ctx;
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  const items = visibleNotifications(ctx);
  const unread = items.filter((n) => !n.readBy.includes(user.id));
  // งานรออนุมัติของผู้ใช้คนนี้ (เอกสาร/แต่งตั้ง/สิทธิ์) — แสดงจนกว่าจะอนุมัติหรือไม่อนุมัติ
  const tasks = [
    ...approvalQueue(ctx).map((i) => ({ id: i.id, title: `${i.doc.code} ${i.doc.name}`, sub: `${APPROVAL_KINDS[i.kind].label} · ส่งโดย ${ctx.db.users.find((u) => u.id === i.by)?.name ?? "-"}` })),
    ...shareRequestQueue(ctx).map((d) => ({ id: `share-${d.id}`, title: `${d.code} ${d.name}`, sub: "คำขอให้สิทธิ์เอกสารข้ามแผนก" })),
    ...departmentRequestQueue(ctx).map((r) => ({ id: `dept-${r.id}`, title: `ขอสร้างแผนก ${r.name}`, sub: `ขอโดย ${ctx.db.users.find((u) => u.id === r.by)?.name ?? "-"}` })),
    ...roleRequestQueue(ctx).map((u) => ({ id: `role-${u.id}`, title: `${u.name}`, sub: `คำขอเปลี่ยนบทบาทเป็น ${assignmentLabel(ctx.db, u.pendingRole)}` })),
    ...accessRequestQueue(ctx).map((i) => ({ id: `access-${i.request.id}`, title: i.category.name, sub: "คำขอเพิ่มสิทธิ์เข้าถึงหมวดหมู่" })),
  ];
  const badgeCount = unread.length + tasks.length;

  const markRead = (ids) => {
    commit((d) => ({
      ...d,
      notifications: d.notifications.map((n) =>
        ids.includes(n.id) && !n.readBy.includes(user.id) ? { ...n, readBy: [...n.readBy, user.id] } : n,
      ),
    }));
    remote(() => api.notifications.markRead(ids));
  };

  return (
    <div className="dropdown" ref={ref}>
      <button
        type="button"
        className="btn btn-light position-relative"
        aria-label="การแจ้งเตือน"
        onClick={() => setOpen((o) => !o)}
      >
        <i className="bi bi-bell" />
        {badgeCount > 0 && (
          <span className="position-absolute top-0 start-100 translate-middle badge rounded-pill bg-danger">
            {badgeCount}
          </span>
        )}
      </button>
      {open && (
        <div className="dropdown-menu dropdown-menu-end show notif-menu shadow p-0" style={{ right: 0, left: "auto" }}>
          {tasks.length > 0 && (
            <>
              <div className="px-3 py-2 border-bottom bg-warning-subtle">
                <strong className="small">
                  <i className="bi bi-check2-square me-1" />
                  รอคุณอนุมัติ ({tasks.length})
                </strong>
              </div>
              {tasks.slice(0, 6).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className="dropdown-item py-2 text-wrap"
                  onClick={() => {
                    setOpen(false);
                    navigate("approvals");
                  }}
                >
                  <div className="small fw-semibold">{t.title}</div>
                  <div className="small text-secondary">{t.sub}</div>
                </button>
              ))}
              {tasks.length > 6 && <div className="small text-secondary px-3 py-1">และอีก {tasks.length - 6} รายการ</div>}
            </>
          )}
          <div className="d-flex justify-content-between align-items-center px-3 py-2 border-bottom">
            <strong className="small">แจ้งเตือนกำหนดตรวจทานเอกสาร</strong>
            {unread.length > 0 && (
              <button type="button" className="btn btn-link btn-sm p-0" onClick={() => markRead(unread.map((n) => n.id))}>
                อ่านทั้งหมด
              </button>
            )}
          </div>
          {items.length === 0 && <div className="text-secondary small p-3">ไม่มีการแจ้งเตือน</div>}
          {items.map((n) => {
            const isUnread = !n.readBy.includes(user.id);
            return (
              <button
                key={n.id}
                type="button"
                className={`dropdown-item py-2 text-wrap ${isUnread ? "bg-warning-subtle" : ""}`}
                onClick={() => {
                  markRead([n.id]);
                  setOpen(false);
                  openDocument(n.doc);
                }}
              >
                <div className="d-flex justify-content-between gap-2">
                  <span className="small fw-semibold">{n.doc.code}</span>
                  <span className={`badge text-bg-${REVIEW_STATUS[n.status].badge}`}>{reviewText(n.doc.reviewDate)}</span>
                </div>
                <div className="small">{n.doc.name}</div>
                <div className="small text-secondary">กำหนดตรวจทาน {formatDate(n.doc.reviewDate)}</div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function TopBar({ ctx, onLogout, onToggleSidebar }) {
  const { db, user, role } = ctx;
  const position = db.positions.find((p) => p.id === user.positionId);
  const [menuOpen, setMenuOpen] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const close = useCallback(() => setMenuOpen(false), []);
  const ref = useDismiss(menuOpen, close);

  return (
    <nav className="app-navbar navbar bg-white border-bottom shadow-sm px-3">
      <div className="d-flex align-items-center gap-2 min-w-0">
        <button type="button" className="btn btn-light d-lg-none" aria-label="เมนู" onClick={onToggleSidebar}>
          <i className="bi bi-list" />
        </button>
        <span className="fs-4">🗄️</span>
        <span className="fw-semibold text-truncate">
          FDMS <span className="d-none d-md-inline text-secondary fw-normal">· {db.settings.systemName} · {db.settings.orgName}</span>
        </span>
      </div>
      <div className="d-flex align-items-center gap-2">
        {ctx.can("dashboard.view") && <NotificationBell ctx={ctx} />}
        <div className="dropdown" ref={ref}>
          <button
            type="button"
            className="btn btn-light d-flex align-items-center gap-2"
            onClick={() => setMenuOpen((o) => !o)}
          >
            <i className={`bi ${user.roleId === "admin" ? "bi-person-gear" : "bi-person-circle"}`} />
            <span className="d-none d-sm-inline small">{user.name}</span>
            <i className="bi bi-chevron-down small" />
          </button>
          {menuOpen && (
            <div className="dropdown-menu dropdown-menu-end show shadow" style={{ right: 0, left: "auto" }}>
              <div className="px-3 py-2 small">
                <div className="fw-semibold">{user.name}</div>
                <div>{position?.name ?? "ไม่ระบุตำแหน่ง"}</div>
                <div className="text-secondary">{role?.name}</div>
                <div className="text-secondary">{user.department}</div>
              </div>
              <div className="dropdown-divider" />
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  setMenuOpen(false);
                  setChangingPassword(true);
                }}
              >
                <i className="bi bi-key me-2" />
                เปลี่ยนรหัสผ่าน
              </button>
              <button type="button" className="dropdown-item text-danger" onClick={onLogout}>
                <i className="bi bi-box-arrow-right me-2" />
                ออกจากระบบ
              </button>
            </div>
          )}
        </div>
      </div>
      {changingPassword && <ChangePasswordModal ctx={ctx} onClose={() => setChangingPassword(false)} />}
    </nav>
  );
}

function Sidebar({ ctx, open, onNavigate }) {
  const { db, route, can, accessOf, accessOfDoc } = ctx;
  const go = (page, params) => {
    navigate(page, params);
    onNavigate();
  };
  const visibleDocs = db.documents.filter((d) => !isArchived(d) && hasAccess(accessOfDoc(d), "meta"));
  const categories = db.categories.filter((c) => hasAccess(accessOf(c), "meta") || visibleDocs.some((d) => d.categoryId === c.id));
  const mainItems = ["dashboard", "documents", "approvals"].filter((k) => can(ROUTES[k].perm));
  const adminItems = ["departments", "categories", "users", "positions", "access", "logs", "reports", "settings"].filter((k) => can(ROUTES[k].perm));
  const counts = { approvals: approvalQueue(ctx).length + roleRequestQueue(ctx).length + accessRequestQueue(ctx).length + departmentRequestQueue(ctx).length + shareRequestQueue(ctx).length };

  const item = (key) => (
    <button
      key={key}
      type="button"
      className={`sidebar-link ${route.page === key && !(key === "documents" && route.params.cat) ? "active" : ""}`}
      onClick={() => go(key)}
    >
      <i className={`bi ${ROUTES[key].icon}`} />
      <span className="flex-grow-1">{ROUTES[key].label}</span>
      {counts[key] > 0 && <span className="badge rounded-pill text-bg-warning">{counts[key]}</span>}
    </button>
  );

  return (
    <aside className={`app-sidebar ${open ? "open" : ""}`}>
      {mainItems.map(item)}

      {can("documents.view") && (
        <>
          <div className="sidebar-heading">หมวดหมู่เอกสาร</div>
          {categories.length === 0 && <div className="small text-secondary px-3">ไม่มีหมวดหมู่ที่เข้าถึงได้</div>}
          {categories.map((c) => {
            const count = visibleDocs.filter((d) => d.categoryId === c.id).length;
            const active = route.page === "documents" && route.params.cat === c.id;
            return (
              <button
                key={c.id}
                type="button"
                className={`sidebar-link ${active ? "active" : ""}`}
                onClick={() => go("documents", { cat: c.id })}
              >
                <span className="fs-5">{c.icon}</span>
                <span className="flex-grow-1 min-w-0">
                  <span className="d-block text-truncate">{c.name}</span>
                  <span className={`small text-${ACCESS_LEVELS[accessOf(c)].badge}-emphasis`}>
                    <i className={`bi ${ACCESS_LEVELS[accessOf(c)].icon} me-1`} />
                    {ACCESS_LEVELS[accessOf(c)].label}
                  </span>
                </span>
                <span className="badge rounded-pill text-bg-light">{count}</span>
              </button>
            );
          })}
        </>
      )}

      {adminItems.length > 0 && (
        <>
          <div className="sidebar-heading">การจัดการ</div>
          {adminItems.map(item)}
        </>
      )}
    </aside>
  );
}

// ---------------------------------------------------------------------------
// แดชบอร์ด + 3.8 การแจ้งเตือนกำหนดตรวจทาน
// ---------------------------------------------------------------------------

function DashboardPage({ ctx }) {
  const { db, user, can, accessOfDoc, openDocument } = ctx;
  const warnDays = db.settings.reviewWarnDays;
  const docs = db.documents.filter((d) => !isArchived(d) && hasAccess(accessOfDoc(d), "meta"));
  const categories = db.categories.filter((c) => docs.some((d) => d.categoryId === c.id));
  const reviewDocs = docs
    .filter((d) => ["due", "overdue"].includes(reviewStatus(d.reviewDate, warnDays)))
    .sort((a, b) => a.reviewDate.localeCompare(b.reviewDate));
  const overdue = reviewDocs.filter((d) => reviewStatus(d.reviewDate, warnDays) === "overdue").length;
  const recentDocs = [...docs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5);
  const recentLogs = (can("logs.view") ? db.activityLogs : db.activityLogs.filter((l) => l.userId === user.id)).slice(0, 8);
  const maxCount = Math.max(1, ...categories.map((c) => docs.filter((d) => d.categoryId === c.id).length));
  const catName = (id) => db.categories.find((c) => c.id === id)?.name ?? "-";

  return (
    <>
      <PageHeader
        icon="bi-speedometer2"
        title={`สวัสดี ${user.name}`}
        subtitle={`${db.positions.find((p) => p.id === user.positionId)?.name ?? "ไม่ระบุตำแหน่ง"} · ${user.department} · ภาพรวมเอกสารที่คุณเข้าถึงได้`}
      />

      <div className="row g-3 mb-4">
        <StatCard icon="bi-files" color="primary" label="เอกสารที่เข้าถึงได้" value={docs.length} onClick={() => navigate("documents")} />
        {can("documents.approve") ? (
          <StatCard icon="bi-check2-square" color="warning" label="รอคุณอนุมัติ" value={approvalQueue(ctx).length + roleRequestQueue(ctx).length + accessRequestQueue(ctx).length + departmentRequestQueue(ctx).length + shareRequestQueue(ctx).length} onClick={() => navigate("approvals")} />
        ) : (
          <StatCard icon="bi-tags" color="info" label="หมวดหมู่" value={categories.length} />
        )}
        <StatCard icon="bi-hourglass-split" color="warning" label={`ใกล้ถึงกำหนดตรวจทาน (${warnDays} วัน)`} value={reviewDocs.length - overdue} />
        <StatCard icon="bi-exclamation-octagon" color="danger" label="เลยกำหนดตรวจทาน" value={overdue} />
      </div>

      <div className="row g-3">
        <div className="col-lg-7">
          <div className="card shadow-sm border-0 h-100">
            <div className="card-header bg-white fw-semibold">
              <i className="bi bi-bell me-2 text-warning" />
              เอกสารที่ใกล้ถึงหรือเลยกำหนดตรวจทาน (Review Date)
            </div>
            <div className="table-responsive">
              <table className="table table-hover mb-0">
                <thead>
                  <tr>
                    <th>รหัส</th>
                    <th>ชื่อเอกสาร</th>
                    <th>ผู้รับผิดชอบ</th>
                    <th>กำหนดตรวจทาน</th>
                  </tr>
                </thead>
                <tbody>
                  {reviewDocs.length === 0 && <EmptyRow colSpan={4} text="ไม่มีเอกสารที่ต้องตรวจทานในช่วงนี้" />}
                  {reviewDocs.map((d) => (
                    <tr key={d.id} role="button" onClick={() => openDocument(d)}>
                      <td className="text-nowrap">{d.code}</td>
                      <td>
                        {d.name}
                        <div className="small text-secondary">{catName(d.categoryId)}</div>
                      </td>
                      <td className="small">{db.users.find((u) => u.id === d.ownerId)?.name ?? "-"}</td>
                      <td className="text-nowrap">
                        <div className="small">{formatDate(d.reviewDate)}</div>
                        <ReviewBadge reviewDate={d.reviewDate} warnDays={warnDays} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div className="col-lg-5">
          <div className="card shadow-sm border-0 mb-3">
            <div className="card-header bg-white fw-semibold">
              <i className="bi bi-pie-chart me-2" />
              จำนวนเอกสารตามหมวดหมู่
            </div>
            <div className="card-body">
              {categories.map((c) => {
                const count = docs.filter((d) => d.categoryId === c.id).length;
                return (
                  <div key={c.id} className="mb-2">
                    <div className="d-flex justify-content-between small">
                      <span className="text-truncate">
                        {c.icon} {c.name}
                      </span>
                      <span className="fw-semibold">{count}</span>
                    </div>
                    <div className="bar-track">
                      <div className="bar-fill" style={{ width: `${(count / maxCount) * 100}%`, background: c.color }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="card shadow-sm border-0">
            <div className="card-header bg-white fw-semibold">
              <i className="bi bi-clock me-2" />
              เอกสารที่อัปเดตล่าสุด
            </div>
            <ul className="list-group list-group-flush">
              {recentDocs.map((d) => (
                <li key={d.id} className="list-group-item list-group-item-action d-flex gap-2 align-items-center" role="button" onClick={() => openDocument(d)}>
                  <FileIcon type={currentVersion(d)?.fileType} />
                  <div className="min-w-0 flex-grow-1">
                    <div className="text-truncate small fw-medium">{d.name}</div>
                    <div className="small text-secondary">
                      {d.code} · v{currentVersion(d)?.version} · {formatDate(d.updatedAt)}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="col-12">
          <div className="card shadow-sm border-0">
            <div className="card-header bg-white fw-semibold d-flex justify-content-between">
              <span>
                <i className="bi bi-clock-history me-2" />
                {can("logs.view") ? "กิจกรรมล่าสุดในระบบ" : "กิจกรรมล่าสุดของคุณ"}
              </span>
              {can("logs.view") && (
                <button type="button" className="btn btn-link btn-sm p-0" onClick={() => navigate("logs")}>
                  ดูทั้งหมด
                </button>
              )}
            </div>
            <LogTable logs={recentLogs} compact />
          </div>
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// 3.4 / 3.5 / 3.6 คลังเอกสาร: จัดการ อัปโหลด/ดาวน์โหลด และค้นหา
// ---------------------------------------------------------------------------

function DocumentsPage({ ctx }) {
  const { db, user, route, accessOf, accessOfDoc, canApprove, canSubmit, commit, persist, recordRemote, notify, log, can, openDocument, downloadDocument } = ctx;
  const warnDays = db.settings.reviewWarnDays;
  const [keyword, setKeyword] = useState("");
  const [dateField, setDateField] = useState("uploaded");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [status, setStatus] = useState("");
  const [formDoc, setFormDoc] = useState(null); // null = ปิด, {} = เพิ่มใหม่, doc = แก้ไข
  const [deleting, setDeleting] = useState(null);
  const [importing, setImporting] = useState(false);

  const catFilter = route.params.cat ?? "";
  const readableDocs = db.documents.filter((d) => hasAccess(accessOfDoc(d), "meta"));
  const categories = db.categories.filter((c) => hasAccess(accessOf(c), "meta") || readableDocs.some((d) => d.categoryId === c.id));
  const editableCats = can("documents.submit") ? db.categories.filter((c) => accessOf(c) === "edit") : [];
  const catMap = Object.fromEntries(db.categories.map((c) => [c.id, c]));
  const userName = (id) => db.users.find((u) => u.id === id)?.name ?? "(ผู้ใช้ถูกลบ)";
  const filterCategory = catMap[catFilter];

  const docs = readableDocs
    .filter((d) => {
      if (catFilter && d.categoryId !== catFilter) return false;
      const k = keyword.trim().toLowerCase();
      if (k && ![d.code, d.name, d.description, currentVersion(d)?.fileName].some((v) => v?.toLowerCase().includes(k))) return false;
        const dateValue = dateField === "uploaded" ? isoToLocalDate(currentVersion(d)?.uploadedAt) : d.reviewDate;
      if (dateFrom && (!dateValue || dateValue < dateFrom)) return false;
      if (dateTo && (!dateValue || dateValue > dateTo)) return false;
      // เอกสารเก็บถาวรแสดงเฉพาะเมื่อเลือกตัวกรอง "เก็บถาวร"
      if (status === "archived") return isArchived(d);
      if (isArchived(d)) return false;
      if (status === "pending") return docStatus(d) === "pending" || !!pendingVersion(d) || !!d.pendingChanges;
      if (status === "rejected") return docStatus(d) === "rejected";
      if (status && reviewStatus(d.reviewDate, warnDays) !== status) return false;
      return true;
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const viewDoc = readableDocs.find((d) => d.id === route.params.view);
  const closeView = () => navigate("documents", { cat: catFilter });

  const resetFilters = () => {
    setKeyword("");
    setDateFrom("");
    setDateTo("");
    setStatus("");
    navigate("documents");
  };

  // ไม่ลบเอกสารจริง: เก็บถาวร (ซ่อนจากรายการ แต่ไฟล์ทุกเวอร์ชันและประวัติยังอยู่) และนำกลับมาใช้ได้
  const setArchived = async (doc, archive) => {
    const at = nowISO();
    const nextDoc = archive
      ? { ...doc, status: "archived", archive: { by: user.id, at, previousStatus: docStatus(doc) } }
      : { ...doc, status: doc.archive?.previousStatus ?? "approved", archive: null, updatedAt: at };
    const failed = await persist(() => api.documents.update(nextDoc));
    if (failed) return notify(`บันทึกไม่สำเร็จ: ${failed}`, "danger");
    const entry = log(archive ? "DOC_ARCHIVE" : "DOC_UNARCHIVE", `${doc.code} ${doc.name}`, `${doc.versions.length} เวอร์ชัน`);
    commit((d) => addLogs({ ...d, documents: d.documents.map((x) => (x.id === doc.id ? nextDoc : x)) }, entry));
    recordRemote([entry]);
    notify(archive ? `เก็บถาวร ${doc.code} แล้ว (ดูได้ที่ตัวกรอง "เก็บถาวร")` : `นำ ${doc.code} กลับมาใช้แล้ว`, archive ? "secondary" : "success");
  };

  const confirmDelete = async () => {
    const doc = deleting;
    setDeleting(null);
    await setArchived(doc, true);
    if (route.params.view === doc.id) closeView();
  };

  const exportList = (type) => {
    const sheet = {
      name: "รายการเอกสาร",
      columns: ["รหัส", "ชื่อเอกสาร", "หมวดหมู่", "เวอร์ชัน", "ไฟล์", "วันที่อัปโหลด", "ผู้รับผิดชอบ", "กำหนดตรวจทาน", "สถานะ"],
      rows: docs.map((d) => [
        d.code,
        d.name,
        catMap[d.categoryId]?.name ?? "-",
        currentVersion(d).version,
        currentVersion(d).fileName,
        formatDate(currentVersion(d).uploadedAt),
        userName(d.ownerId),
        formatDate(d.reviewDate),
        REVIEW_STATUS[reviewStatus(d.reviewDate, warnDays)].label,
      ]),
    };
    if (type === "excel") exportExcel(`document-list-${todayISO()}`, [sheet]);
    else exportPdf("รายการเอกสาร", [sheet]);
    const entry = log("REPORT_EXPORT", "รายการเอกสาร", type === "excel" ? "Excel" : "PDF");
    commit((d) => addLogs(d, entry));
    recordRemote(entry);
  };

  return (
    <>
      <PageHeader
        icon={filterCategory ? "bi-folder2-open" : "bi-folder2-open"}
        title={filterCategory ? `${filterCategory.icon} ${filterCategory.name}` : "คลังเอกสาร"}
        subtitle={
          filterCategory ? (
            <>
              สิทธิ์ของคุณ: <AccessBadge level={accessOf(filterCategory)} /> · {ACCESS_LEVELS[accessOf(filterCategory)].desc}
            </>
          ) : (
            "ค้นหาและจัดการเอกสารตามสิทธิ์ที่ได้รับ"
          )
        }
        actions={
          <>
            {can("reports.view") && <ExportButtons onExcel={() => exportList("excel")} onPdf={() => exportList("pdf")} />}
            {editableCats.length > 0 && (
              <button type="button" className="btn btn-outline-dark" onClick={() => setImporting(true)}>
                <i className="bi bi-files me-1" />
                นำเข้าหลายไฟล์
              </button>
            )}
            {editableCats.length > 0 && (
              <button type="button" className="btn btn-dark" onClick={() => setFormDoc({})}>
                <i className="bi bi-cloud-upload me-1" />
                เพิ่มเอกสาร
              </button>
            )}
          </>
        }
      />

      {/* Advanced Search */}
      <div className="card shadow-sm border-0 mb-3">
        <div className="card-body">
          <div className="row g-2">
            <div className="col-md-6 col-xl-4">
              <label className="form-label small mb-1">ค้นหา (ชื่อ / รหัส / ชื่อไฟล์)</label>
              <div className="input-group">
                <span className="input-group-text bg-white">
                  <i className="bi bi-search" />
                </span>
                <input className="form-control" value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="เช่น DOC-FIN-001 หรือ งบดุล" />
              </div>
            </div>
            <div className="col-md-6 col-xl-2">
              <label className="form-label small mb-1">หมวดหมู่</label>
              <select className="form-select" value={catFilter} onChange={(e) => navigate("documents", { cat: e.target.value })}>
                <option value="">ทุกหมวดหมู่</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="col-6 col-md-3 col-xl-2">
              <label className="form-label small mb-1">กรองตามวันที่</label>
              <select className="form-select" value={dateField} onChange={(e) => setDateField(e.target.value)}>
                <option value="uploaded">วันที่อัปโหลด</option>
                <option value="review">วันที่ตรวจทาน</option>
              </select>
            </div>
            <div className="col-6 col-md-3 col-xl-2">
              <label className="form-label small mb-1">ตั้งแต่</label>
              <input type="date" className="form-control" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
            </div>
            <div className="col-6 col-md-3 col-xl-2">
              <label className="form-label small mb-1">ถึง</label>
              <input type="date" className="form-control" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
            </div>
            <div className="col-6 col-md-3 col-xl-2">
              <label className="form-label small mb-1">สถานะ</label>
              <select className="form-select" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">ทั้งหมด</option>
                <option value="overdue">เลยกำหนด</option>
                <option value="due">ใกล้ถึงกำหนด</option>
                <option value="ok">ปกติ</option>
                <option value="pending">รออนุมัติ</option>
                <option value="rejected">ไม่อนุมัติ</option>
                <option value="archived">เก็บถาวร</option>
              </select>
            </div>
            <div className="col-md-3 col-xl-2 d-flex align-items-end">
              <button type="button" className="btn btn-outline-secondary w-100" onClick={resetFilters}>
                <i className="bi bi-x-circle me-1" />
                ล้างตัวกรอง
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="card shadow-sm border-0">
        <div className="card-header bg-white small text-secondary">พบ {docs.length} รายการ</div>
        <div className="table-responsive">
          <table className="table table-hover mb-0">
            <thead>
              <tr>
                <th>รหัส</th>
                <th>ชื่อเอกสาร</th>
                <th>หมวดหมู่</th>
                <th className="text-center">เวอร์ชัน</th>
                <th>วันที่อัปโหลด</th>
                <th>ผู้รับผิดชอบ</th>
                <th>กำหนดตรวจทาน</th>
                <th className="text-end">การกระทำ</th>
              </tr>
            </thead>
            <tbody>
              {docs.length === 0 && <EmptyRow colSpan={8} text="ไม่พบเอกสารตามเงื่อนไขที่ค้นหา" />}
              {docs.map((d) => {
                const access = accessOfDoc(d);
                const v = currentVersion(d);
                return (
                  <tr key={d.id}>
                    <td className="text-nowrap fw-medium">{d.code}</td>
                   <td>
            <div className="d-flex align-items-center gap-2" role="button" onClick={() => openDocument(d)}>
              <FileIcon type={v?.fileType} />
              <div className="min-w-0">
                <div className="fw-medium">
                  {d.name}
                  {d.access?.mode === "custom" && <i className="bi bi-shield-lock text-warning ms-1" title="กำหนดสิทธิ์เฉพาะเอกสาร" />}
                  <DocStatusBadges doc={d} className="ms-1" />
                </div>
                <div className="small text-secondary">
                  {v?.fileName} &middot; {formatSize(v?.fileSize)}
                </div>
              </div>
            </div>
          </td>
             
                    <td className="small">
                      {catMap[d.categoryId]?.icon} {catMap[d.categoryId]?.name}
                    </td>
                    <td className="text-center">
                      <span className="badge text-bg-light border">v{v?.version}</span>
                    </td>
                    <td className="small text-nowrap">{formatDate(v?.uploadedAt)}</td>
                    <td className="small">{userName(d.ownerId)}</td>
                    <td className="text-nowrap">
                      <div className="small">{formatDate(d.reviewDate)}</div>
                      <ReviewBadge reviewDate={d.reviewDate} warnDays={warnDays} />
                    </td>
                    <td className="text-end text-nowrap">
                      <button type="button" className="btn btn-sm btn-outline-secondary btn-icon me-1" title="เปิดดู" onClick={() => openDocument(d)}>
                        <i className="bi bi-eye" />
                      </button>
                      {hasAccess(access, "download") && (
                        <button type="button" className="btn btn-sm btn-outline-success btn-icon me-1" title="ดาวน์โหลด" onClick={() => downloadDocument(d)}>
                          <i className="bi bi-download" />
                        </button>
                      )}
                      {!isArchived(d) && (canSubmit(d) || canApprove(d)) && (
                        <button type="button" className="btn btn-sm btn-outline-primary btn-icon me-1" title="แก้ไข / อัปโหลดเวอร์ชันใหม่" onClick={() => setFormDoc(d)}>
                          <i className="bi bi-pencil" />
                        </button>
                      )}
                      {canApprove(d) &&
                        (isArchived(d) ? (
                          <button type="button" className="btn btn-sm btn-outline-success btn-icon" title="นำกลับมาใช้" onClick={() => setArchived(d, false)}>
                            <i className="bi bi-arrow-counterclockwise" />
                          </button>
                        ) : (
                          <button type="button" className="btn btn-sm btn-outline-secondary btn-icon" title="เก็บถาวร (ยกเลิกการใช้งาน)" onClick={() => setDeleting(d)}>
                            <i className="bi bi-archive" />
                          </button>
                        ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {viewDoc && (
        <DocumentDetailModal
          key={`${viewDoc.id}-${currentVersion(viewDoc)?.version}`}
          ctx={ctx}
          doc={viewDoc}
          onClose={closeView}
          onEdit={() => setFormDoc(viewDoc)}
        />
      )}
      {formDoc && (
        <DocumentFormModal
          ctx={ctx}
          doc={formDoc.id ? formDoc : null}
          editableCats={editableCats}
          defaultCategoryId={editableCats.some((c) => c.id === catFilter) ? catFilter : editableCats[0]?.id}
          onClose={() => setFormDoc(null)}
        />
      )}
      {importing && (
        <ImportFilesModal
          ctx={ctx}
          editableCats={editableCats}
          defaultCategoryId={editableCats.some((c) => c.id === catFilter) ? catFilter : editableCats[0]?.id}
          onClose={() => setImporting(false)}
        />
      )}
      {deleting && (
        <ConfirmModal
          title="ยืนยันการเก็บถาวรเอกสาร"
          danger={false}
          message={
            <>
              ต้องการเก็บถาวร (ยกเลิกการใช้งาน) เอกสาร <strong>{deleting.code} {deleting.name}</strong> ใช่หรือไม่?
              <div className="text-secondary small mt-2">
                เอกสารจะถูกซ่อนจากรายการ แต่ไฟล์ทั้ง {deleting.versions.length} เวอร์ชันและประวัติยังอยู่ครบ นำกลับมาใช้ได้จากตัวกรอง "เก็บถาวร"
              </div>
            </>
          }
          confirmLabel="เก็บถาวร"
          onConfirm={confirmDelete}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  );
}

function DocumentDetailModal({ ctx, doc, onClose, onEdit }) {
  const { db, user, accessOfDoc, canApprove, canSubmit, downloadDocument } = ctx;
  const category = db.categories.find((c) => c.id === doc.categoryId);
  const access = accessOfDoc(doc);
  const version = currentVersion(doc);
  const [previewUrl, setPreviewUrl] = useState(null);
  const userName = (id) => db.users.find((u) => u.id === id)?.name ?? "(ผู้ใช้ถูกลบ)";

 const hasFile = !!version?.blobKey || USE_API;
  const canViewContent = hasAccess(access, "read");

    useEffect(() => {
      if (!canViewContent || !hasFile || version?.fileType !== "pdf") return undefined;
      let url = null;
      let cancelled = false;
      (version?.blobKey ? fileStore.get(version?.blobKey) : Promise.resolve(null))
        .then((blob) => blob ?? (USE_API ? api.documents.file(doc.id, version?.version) : null))
        .then((blob) => {
          if (cancelled || !blob) return;
          url = URL.createObjectURL(blob);
          setPreviewUrl(url);
        })
        .catch((err) => console.error(err));
      return () => {
        cancelled = true;
        if (url) URL.revokeObjectURL(url);
      };
    }, [canViewContent, hasFile, doc.id, version?.version, version?.blobKey, version?.fileType]);

  const meta = [
    ["รหัสเอกสาร", doc.code],
    ["หมวดหมู่", `${category?.icon ?? ""} ${category?.name ?? "-"}`],
    ["แผนกเจ้าของหมวดหมู่", category?.department || "ทุกแผนก (ใช้ร่วมกัน)"],
    ["เวอร์ชันปัจจุบัน", `v${version?.version}`],
    ["ไฟล์", `${version?.fileName} (${formatSize(version?.fileSize)})`],
    ["วันที่อัปโหลด", formatDateTime(version?.uploadedAt)],
    ["ผู้อัปโหลด", userName(version?.uploadedBy)],
    ["ผู้รับผิดชอบ", userName(doc.ownerId)],
    ["วันที่ต้องตรวจทาน", formatDate(doc.reviewDate)],
    ["สร้างเมื่อ", `${formatDateTime(doc.createdAt)} โดย ${userName(doc.createdBy)}`],
  ];
  const rejectedNote = docStatus(doc) === "rejected" ? doc.review?.note : "";
  const versionHistory = [...doc.versions].reverse().filter((v) => versionStatus(v) === "approved" || canApprove(doc) || v.uploadedBy === user.id || user.roleId === "admin");

  return (
    <Modal
      size="xl"
      title={
        <span className="d-flex align-items-center gap-2">
          <FileIcon type={version?.fileType} />
          {doc.name}
        </span>
      }
      onClose={onClose}
      footer={
        <>
          <span className="me-auto small">
            สิทธิ์ของคุณ: <AccessBadge level={access} />
            {user.roleId === "admin" && <span className="text-secondary ms-1">(ผู้ดูแลระบบเห็นเฉพาะข้อมูลเอกสาร)</span>}
          </span>
          {canApprove(doc) && (docStatus(doc) === "pending" || pendingVersion(doc) || doc.pendingChanges) && (
            <button type="button" className="btn btn-warning" onClick={() => navigate("approvals")}>
              <i className="bi bi-check2-square me-1" />
              ไปหน้าอนุมัติ
            </button>
          )}
          {!isArchived(doc) && (canSubmit(doc) || canApprove(doc)) && (
            <button type="button" className="btn btn-outline-primary" onClick={onEdit}>
              <i className="bi bi-pencil me-1" />
              แก้ไข / อัปโหลดเวอร์ชันใหม่
            </button>
          )}
          {hasAccess(access, "download") && (
            <button type="button" className="btn btn-success" onClick={() => downloadDocument(doc)}>
              <i className="bi bi-download me-1" />
              ดาวน์โหลด
            </button>
          )}
        </>
      }
    >
      <div className="row g-3">
        <div className="col-lg-5">
          <table className="table table-sm">
            <tbody>
              {meta.map(([k, v]) => (
                <tr key={k}>
                  <th className="text-secondary fw-normal small w-50">{k}</th>
                  <td className="small">{v}</td>
                </tr>
              ))}
              <tr>
                <th className="text-secondary fw-normal small">สถานะการอนุมัติ</th>
                <td>
                  <ApprovalBadge status={docStatus(doc)} /> {docStatus(doc) === "approved" && <DocStatusBadges doc={doc} />}
                  {rejectedNote && <div className="small text-danger mt-1">เหตุผล: {rejectedNote}</div>}
                </td>
              </tr>
              <tr>
                <th className="text-secondary fw-normal small">สถานะตรวจทาน</th>
                <td>
                  <ReviewBadge reviewDate={doc.reviewDate} warnDays={db.settings.reviewWarnDays} />
                </td>
              </tr>
            </tbody>
          </table>
          {doc.description && (
            <>
              <div className="small text-secondary">รายละเอียด</div>
              <p className="small">{doc.description}</p>
            </>
          )}
          <DocAccessSummary db={db} doc={doc} />
        </div>
        <div className="col-lg-7">
          {previewUrl ? (
            <iframe className="preview-frame" src={previewUrl} title={doc.name} />
          ) : (
            <div className="bg-light rounded-3 p-4 text-center text-secondary h-100 d-flex flex-column justify-content-center">
             <i className={`bi ${canViewContent ? FILE_ICONS[version?.fileType] ?? "bi-file-earmark" : "bi-file-earmark-lock"} display-4`} />
            <div className="mt-2 small">
              {!canViewContent
                ? "ผู้ดูแลระบบเห็นเฉพาะข้อมูลเอกสาร — ไม่สามารถเปิดดูเนื้อหาไฟล์ได้"
                : !hasFile
                ? "เอกสารตัวอย่าง (ข้อมูลจำลอง) — ยังไม่มีไฟล์จริง"
                : version?.fileType === "pdf"
                ? "กำลังโหลดตัวอย่าง..."
                : "ไม่สามารถแสดงตัวอย่างไฟล์ประเภทนี้ในเบราว์เซอร์ได้"}
            </div>
            {hasFile && version?.fileType !== "pdf" && hasAccess(access, "download") && (
              <div className="small">กรุณาดาวน์โหลดเพื่อเปิดดู</div>
            )}
          </div>
          )}
        </div>
      </div>

      <h6 className="mt-4 fw-semibold">
        <i className="bi bi-layers me-2" />
        ประวัติเวอร์ชัน (Version History)
      </h6>
      <div className="table-responsive">
        <table className="table table-sm">
          <thead>
            <tr>
              <th>เวอร์ชัน</th>
              <th>ไฟล์</th>
              <th>ขนาด</th>
              <th>อัปโหลดเมื่อ</th>
              <th>โดย</th>
              <th>สถานะ</th>
              <th>หมายเหตุ</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {versionHistory.map((v) => (
              <tr key={v.blobKey ?? v.version} className={versionStatus(v) === "rejected" ? "text-secondary" : ""}>
                <td>
                  <span className={`badge ${v === version ? "text-bg-dark" : "text-bg-light border"}`}>v{v.version}</span>
                </td>
                <td className="small">{v.fileName}</td>
                <td className="small text-nowrap">{formatSize(v.fileSize)}</td>
                <td className="small text-nowrap">{formatDateTime(v.uploadedAt)}</td>
                <td className="small">{userName(v.uploadedBy)}</td>
                <td className="small text-nowrap">
                  <ApprovalBadge status={versionStatus(v)} />
                  {v.reviewedBy && versionStatus(v) !== "pending" && <div className="text-secondary">โดย {userName(v.reviewedBy)}</div>}
                </td>
                <td className="small">
                  {v.note || "-"}
                  {v.reviewNote && versionStatus(v) === "rejected" && <div className="text-danger">{v.reviewNote}</div>}
                </td>
                <td className="text-end">
                  {hasAccess(access, "download") && (
                    <button type="button" className="btn btn-sm btn-outline-success btn-icon" title="ดาวน์โหลดเวอร์ชันนี้" onClick={() => downloadDocument(doc, v)}>
                      <i className="bi bi-download" />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

function DocumentFormModal({ ctx, doc, editableCats, defaultCategoryId, onClose }) {
  const { db, user, commit, persist, recordRemote, notify, log, canApprove } = ctx;
  const isEdit = !!doc;
  const published = isEdit && docStatus(doc) === "approved";
  // แก้ไขเอกสาร: ย้ายได้เฉพาะหมวดหมู่ของแผนกเดิม (ย้ายข้ามแผนก = เปลี่ยนผู้อนุมัติ จึงไม่อนุญาต ให้สร้างเอกสารใหม่แทน)
  const currentDept = isEdit ? db.categories.find((c) => c.id === doc.categoryId)?.department : null;
  const allowedCats = isEdit
    ? [...editableCats.filter((c) => c.department === currentDept && c.id !== doc.categoryId), ...db.categories.filter((c) => c.id === doc.categoryId)]
    : editableCats;
  const [accessState, setAccess] = useState(() => doc?.access ?? defaultDocAccess());
  // กำหนดสิทธิ์เฉพาะเอกสารได้เฉพาะหัวหน้า/ผู้บริหารที่อนุมัติได้ — พนักงานให้สิทธิ์คนอื่นไม่ได้เลย (ใช้ค่าเดิมของเอกสารเสมอ)
  const canSetAccess = roleHas(db, user, "documents.approve");
  const access = canSetAccess ? accessState : doc?.access ?? defaultDocAccess();
  const [values, setValues] = useState(() =>
    doc
      ? {
          code: doc.code,
          name: doc.name,
          categoryId: doc.categoryId,
          ownerId: doc.ownerId,
          reviewDate: doc.reviewDate ?? "",
          description: doc.description ?? "",
        }
      : {
          code: suggestCode(db, editableCats.find((c) => c.id === defaultCategoryId)),
          name: "",
          categoryId: defaultCategoryId ?? "",
          ownerId: user.id,
          reviewDate: addDaysISO(365),
          description: "",
        },
  );
  const [codeTouched, setCodeTouched] = useState(isEdit);
  const [file, setFile] = useState(null);
  const [fileError, setFileError] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [dragOver, setDragOver] = useState(false);

  const set = (key, value) => setValues((v) => ({ ...v, [key]: value }));
  // หัวหน้าที่อนุมัติเอกสารนี้ได้ บันทึกแล้วมีผลทันที — พนักงานต้องส่งให้หัวหน้าอนุมัติก่อนเผยแพร่
  const draft = { ...(doc ?? {}), categoryId: values.categoryId, ownerId: values.ownerId, access, status: "approved" };
  // บันทึกแล้วมีผลทันทีเฉพาะเอกสารใหม่ของหัวหน้าเอง หรือเอกสารที่เผยแพร่แล้ว
  // เอกสารที่ยังรออนุมัติ/ไม่ผ่าน แม้หัวหน้าแก้ไขก็ยังต้องกดอนุมัติจากหน้า "รออนุมัติ" (ไม่ให้เผยแพร่ไฟล์ที่ยังไม่ตรวจ)
  const autoApprove = canApproveDoc(db, user, draft) && (!isEdit || (published && canApprove(doc)));
  const pending = isEdit ? pendingVersion(doc) : null;
  const nextNumber = isEdit ? nextVersionNumber(doc) : 1;
  const approvers = approversOf(db, db.categories.find((c) => c.id === values.categoryId));

  const changeCategory = (categoryId) => {
    setValues((v) => ({
      ...v,
      categoryId,
      code: codeTouched ? v.code : suggestCode(db, db.categories.find((c) => c.id === categoryId)),
    }));
  };

  const pickFile = (picked) => {
    if (!picked) return;
    const err = validateFile(picked);
    setFileError(err ?? "");
    setFile(err ? null : picked);
    if (!err && !values.name.trim()) set("name", picked.name.replace(/\.[^.]+$/, ""));
  };

  const submit = async (e) => {
    e.preventDefault();
    const v = { ...values, code: values.code.trim().toUpperCase(), name: values.name.trim(), description: values.description.trim() };
    const errs = {};
    if (!v.code) errs.code = "กรุณากรอกรหัสเอกสาร";
    else if (db.documents.some((d) => d.code.toUpperCase() === v.code && d.id !== doc?.id)) errs.code = "รหัสเอกสารนี้ถูกใช้แล้ว";
    if (!v.name) errs.name = "กรุณากรอกชื่อเอกสาร";
    if (!allowedCats.some((c) => c.id === v.categoryId)) errs.categoryId = isEdit ? "ย้ายได้เฉพาะหมวดหมู่ของแผนกเดิม" : "กรุณาเลือกหมวดหมู่ที่คุณมีสิทธิ์จัดการ";
    if (!v.ownerId) errs.ownerId = "กรุณาเลือกผู้รับผิดชอบ";
    if (!v.reviewDate) errs.reviewDate = "กรุณากำหนดวันที่ต้องตรวจทาน";
    if (!isEdit && !file) errs.file = "กรุณาเลือกไฟล์เอกสาร";
    if (isEdit && published && !autoApprove && !file) errs.file = "การส่งแก้ไขต้องแนบไฟล์เวอร์ชันใหม่ (หัวหน้าจะอนุมัติไฟล์และการแก้ไขพร้อมกัน)";
    setErrors(errs);
    if (Object.keys(errs).length || fileError) return;

    if (!autoApprove && !approvers.length) {
      setSubmitError("ยังไม่มีหัวหน้าหรือผู้บริหารที่อนุมัติเอกสารหมวดหมู่นี้ได้ กรุณาแจ้งผู้ดูแลระบบให้แต่งตั้งหัวหน้าแผนกก่อน");
      return;
    }
    const labels = { code: "รหัส", name: "ชื่อ", categoryId: "หมวดหมู่", ownerId: "ผู้รับผิดชอบ", reviewDate: "วันที่ตรวจทาน", description: "รายละเอียด" };
    const changed = isEdit ? Object.keys(labels).filter((k) => (doc[k] ?? "") !== v[k]).map((k) => labels[k]) : [];
    const accessChanged = isEdit && JSON.stringify(doc.access ?? defaultDocAccess()) !== JSON.stringify(access);
    if (isEdit && !file && !changed.length && !accessChanged) {
      notify("ไม่มีข้อมูลที่เปลี่ยนแปลง", "secondary");
      return onClose();
    }

    setSaving(true);
    setSubmitError("");
    const at = nowISO();
    const target = `${v.code} ${v.name}`;
    const status = autoApprove ? "approved" : "pending";
    const reviewed = autoApprove ? { reviewedBy: user.id, reviewedAt: at, reviewNote: "หัวหน้าบันทึกเอง (อนุมัติอัตโนมัติ)" } : {};
    // สิทธิ์ข้ามแผนกที่เพิ่มขึ้น แยกไปรอผู้บริหารอนุมัติ ส่วนที่เหลือมีผลทันที
    const split = splitCrossDeptGrants(db, access, doc?.access, db.categories.find((c) => c.id === v.categoryId));
    const accessToSave = split.effective;
    const shareToRequest = split.pending ? { ...split.pending, by: user.id, at } : doc?.pendingShare ?? null;
    let newVersion = null;
    try {
      if (file) {
        const blobKey = uid();
        await fileStore.put(blobKey, file);
        newVersion = {
          version: isEdit ? nextVersionNumber(doc) : 1,
          fileName: file.name,
          fileType: fileExt(file.name),
          fileSize: file.size,
          uploadedAt: at,
          uploadedBy: user.id,
          blobKey,
          note: note.trim() || (isEdit ? "" : "เวอร์ชันเริ่มต้น"),
          status,
          ...reviewed,
        };
      }
    } catch (err) {
      console.error(err);
      setSubmitError("อ่านไฟล์ไม่สำเร็จ กรุณาเลือกไฟล์ใหม่อีกครั้ง");
      return setSaving(false);
    }

    let nextDoc;
    let superseded = [];
    const entries = [];
    if (!isEdit) {
      nextDoc = { id: uid(), ...v, access: accessToSave, pendingShare: shareToRequest, createdAt: at, createdBy: user.id, updatedAt: at, status, pendingChanges: null, review: autoApprove ? { by: user.id, at } : null, versions: [newVersion] };
      entries.push(log("DOC_CREATE", target, `${newVersion.fileName} (${formatSize(newVersion.fileSize)})`));
      if (access.mode === "custom") entries.push(log("DOC_ACCESS", target, describeDocAccess(db, accessToSave)));
    } else {
      // พนักงานส่งไฟล์ใหม่แทนไฟล์ที่ยังรออนุมัติอยู่ → ไฟล์เดิมถือว่าถูกแทนที่
      if (!autoApprove && newVersion) {
        superseded = doc.versions
          .filter((x) => versionStatus(x) === "pending")
          .map((x) => ({ ...x, status: "rejected", reviewedBy: user.id, reviewedAt: at, reviewNote: "ถูกแทนที่ด้วยไฟล์ที่ส่งใหม่" }));
      }
      const versions = sortVersions([...doc.versions.map((x) => superseded.find((s) => s.blobKey === x.blobKey) ?? x), ...(newVersion ? [newVersion] : [])]);
      if (autoApprove) {
        nextDoc = { ...doc, ...v, access: accessToSave, pendingShare: shareToRequest, updatedAt: at, status: "approved", versions };
      } else if (published) {
        // เอกสารที่เผยแพร่แล้ว: ข้อมูลที่พนักงานแก้ไขเก็บเป็น "คำขอแก้ไข" จนกว่าหัวหน้าจะอนุมัติ
        // การแก้ไขข้อมูลผูกกับไฟล์ใหม่ที่ส่งมาพร้อมกัน (ไฟล์เดิมที่ถูกแทนที่จะทิ้งการแก้ไขเดิมไปด้วย)
        const pendingChanges = changed.length || accessChanged ? { values: v, access, by: user.id, at, fields: changed, accessChanged } : null;
        nextDoc = { ...doc, pendingChanges, versions };
      } else {
        // เอกสารใหม่ที่ยังไม่อนุมัติ/ไม่ผ่าน: แก้ไขได้เลยแล้วส่งอนุมัติใหม่
        nextDoc = { ...doc, ...v, access: accessToSave, pendingShare: shareToRequest, updatedAt: at, status: "pending", review: null, versions };
      }
      if (changed.length) entries.push(log("DOC_UPDATE", target, `แก้ไข: ${changed.join(", ")}`));
      if (newVersion) entries.push(log("DOC_VERSION", target, `v${newVersion.version} · ${newVersion.fileName}${autoApprove ? "" : " (รออนุมัติ)"}`));
      if (accessChanged) entries.push(log("DOC_ACCESS", target, describeDocAccess(db, accessToSave)));
    }
    if (!autoApprove) entries.push(log("DOC_SUBMIT", target, "ส่งให้หัวหน้าแผนกอนุมัติ"));
    if (split.pending) entries.push(log("SHARE_REQUEST", target, `ขอให้สิทธิ์ข้ามแผนก ${Object.keys(split.pending.positions).length + Object.keys(split.pending.users).length} รายการ — รอผู้บริหารอนุมัติ`));

    const failed = await persist(async () => {
      if (!isEdit) return api.documents.create(nextDoc, file);
      if (newVersion) await api.documents.addVersion(doc.id, newVersion, file);
      await api.documents.update(nextDoc);
      for (const x of superseded) await api.documents.updateVersion(x);
    });
    if (failed) {
      if (newVersion) fileStore.remove([newVersion.blobKey]).catch(console.error);
      setSubmitError(failed);
      return setSaving(false);
    }

    commit((d) =>
      addLogs({ ...d, documents: isEdit ? d.documents.map((x) => (x.id === doc.id ? nextDoc : x)) : [...d.documents, nextDoc] }, entries),
    );
    recordRemote(entries);
    if (!autoApprove) notify(`ส่ง ${v.code} ให้หัวหน้าอนุมัติแล้ว${newVersion ? ` (v${newVersion.version} จะเผยแพร่เมื่ออนุมัติ)` : ""}`, "info");
    else if (newVersion) notify(`บันทึกสำเร็จ — เวอร์ชันปัจจุบันของ ${v.code} คือ v${newVersion.version}`);
    else notify(isEdit ? "บันทึกการแก้ไขสำเร็จ" : `เพิ่มเอกสาร ${v.code} สำเร็จ`);
    onClose();
  };

  const invalid = (key) => (errors[key] ? "is-invalid" : "");

  return (
    <Modal
      size="lg"
      title={isEdit ? `แก้ไขเอกสาร ${doc.code}` : "เพิ่มเอกสารใหม่"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-light" onClick={onClose}>
            ยกเลิก
          </button>
          <button type="submit" form="document-form" className="btn btn-dark" disabled={saving}>
            {saving ? <span className="spinner-border spinner-border-sm me-2" /> : <i className={`bi ${autoApprove ? "bi-check2" : "bi-send"} me-1`} />}
            {saving ? (file ? "กำลังอัปโหลดไฟล์..." : "กำลังบันทึก...") : autoApprove ? "บันทึก" : "ส่งให้หัวหน้าอนุมัติ"}
          </button>
        </>
      }
    >
      <form id="document-form" onSubmit={submit} noValidate>
        <UploadFlow autoApprove={autoApprove} approvers={approvers} />
        {submitError && (
          <div className="alert alert-danger small py-2" role="alert">
            <i className="bi bi-exclamation-triangle me-1" />
            บันทึกไม่สำเร็จ: {submitError}
          </div>
        )}

        <div className="row g-3">
          <div className="col-md-6">
            <label className="form-label small">หมวดหมู่ *</label>
            <select className={`form-select ${invalid("categoryId")}`} value={values.categoryId} onChange={(e) => changeCategory(e.target.value)}>
              <option value="">-- เลือกหมวดหมู่ --</option>
              {allowedCats.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.icon} {c.name}
                </option>
              ))}
            </select>
            <div className="invalid-feedback">{errors.categoryId}</div>
          </div>
          <div className="col-md-6">
            <label className="form-label small">รหัสเอกสาร *</label>
            <div className="input-group has-validation">
              <input
                className={`form-control ${invalid("code")}`}
                value={values.code}
                onChange={(e) => {
                  setCodeTouched(true);
                  set("code", e.target.value);
                }}
              />
              {!isEdit && (
                <button
                  type="button"
                  className="btn btn-outline-secondary"
                  title="สร้างรหัสอัตโนมัติ"
                  onClick={() => {
                    setCodeTouched(false);
                    set("code", suggestCode(db, db.categories.find((c) => c.id === values.categoryId)));
                  }}
                >
                  <i className="bi bi-magic" />
                </button>
              )}
              <div className="invalid-feedback">{errors.code}</div>
            </div>
          </div>
          <div className="col-12">
            <label className="form-label small">ชื่อเอกสาร *</label>
            <input className={`form-control ${invalid("name")}`} value={values.name} onChange={(e) => set("name", e.target.value)} />
            <div className="invalid-feedback">{errors.name}</div>
          </div>
          <div className="col-md-6">
            <label className="form-label small">ผู้รับผิดชอบ *</label>
            <select className={`form-select ${invalid("ownerId")}`} value={values.ownerId} onChange={(e) => set("ownerId", e.target.value)}>
              {db.users
                .filter((u) => u.active || u.id === values.ownerId)
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.department})
                  </option>
                ))}
            </select>
          </div>
          <div className="col-md-6">
            <label className="form-label small">วันที่ต้องตรวจทานเอกสาร (Review Date) *</label>
            <input type="date" className={`form-control ${invalid("reviewDate")}`} value={values.reviewDate} onChange={(e) => set("reviewDate", e.target.value)} />
            <div className="invalid-feedback">{errors.reviewDate}</div>
          </div>
          <div className="col-12">
            <label className="form-label small">รายละเอียด</label>
            <textarea className="form-control" rows={2} value={values.description} onChange={(e) => set("description", e.target.value)} />
          </div>
          <div className="col-12">
            <label className="form-label small d-flex flex-wrap gap-2 align-items-center">
              {isEdit ? (published && !autoApprove ? "ไฟล์เวอร์ชันใหม่ *" : "อัปโหลดไฟล์เวอร์ชันใหม่ — ไม่บังคับ") : "ไฟล์เอกสาร *"}
              {isEdit && (
                <span className="badge text-bg-light border fw-normal">
                  ปัจจุบัน v{currentVersion(doc)?.version} <i className="bi bi-arrow-right mx-1" />
                  {file ? <strong>v{nextNumber}</strong> : `v${nextNumber} เมื่อแนบไฟล์`}
                  {!autoApprove && published && " (หลังอนุมัติ)"}
                </span>
              )}
            </label>
            {pending && (
              <div className="alert alert-warning small py-2 mb-2">
                ไฟล์ <strong>{pending.fileName}</strong> กำลังรออนุมัติ{autoApprove ? " — อนุมัติได้ที่เมนู “รออนุมัติ”" : " — ถ้าแนบไฟล์ใหม่ ไฟล์นี้จะถูกแทนที่"}
              </div>
            )}
            <label
              className={`d-block border border-2 border-dashed rounded-3 p-3 text-center ${dragOver ? "border-primary bg-primary-subtle" : "bg-light"} ${errors.file || fileError ? "border-danger" : ""}`}
              style={{ borderStyle: "dashed", cursor: "pointer" }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                pickFile(e.dataTransfer.files[0]);
              }}
            >
              <input
                type="file"
                className="d-none"
                accept={ACCEPT_ATTR}
                onChange={(e) => {
                  pickFile(e.target.files[0]);
                  e.target.value = "";
                }}
              />
              <i className="bi bi-cloud-arrow-up fs-3 d-block" />
              {file ? (
                <span className="small fw-medium">
                  {file.name} ({formatSize(file.size)})
                </span>
              ) : (
                <span className="small text-secondary">ลากไฟล์มาวาง หรือคลิกเพื่อเลือกไฟล์</span>
              )}
              <FileTypeHint />
            </label>
            {(fileError || errors.file) && <div className="text-danger small mt-1">{fileError || errors.file}</div>}
          </div>
          {file && (
            <div className="col-12">
              <label className="form-label small">หมายเหตุการแก้ไขเวอร์ชัน (แจ้งหัวหน้าว่าแก้อะไร)</label>
              <input className="form-control" value={note} onChange={(e) => setNote(e.target.value)} placeholder="เช่น ปรับปรุงขั้นตอนที่ 3" />
            </div>
          )}
          <div className="col-12">
            {canSetAccess ? (
              <DocAccessEditor
                db={db}
                category={db.categories.find((c) => c.id === values.categoryId)}
                ownerId={values.ownerId}
                value={access}
                onChange={setAccess}
              />
            ) : (
              <div className="border rounded-3 p-3 bg-light small">
                <i className="bi bi-shield-lock me-1" />
                สิทธิ์การเข้าถึงเอกสารนี้ใช้ตามสิทธิ์ของหมวดหมู่ · การกำหนดสิทธิ์ให้ผู้อื่นทำได้เฉพาะหัวหน้าแผนก
              </div>
            )}
          </div>
        </div>
      </form>
    </Modal>
  );
}

function describeDocAccess(db, access) {
  if (access.mode !== "custom") return "ใช้สิทธิ์ตามหมวดหมู่";
  const parts = [
    ...Object.entries(access.positions ?? {})
      .filter(([, level]) => level !== "none")
      .map(([id, level]) => `${db.positions.find((p) => p.id === id)?.name ?? id}: ${ACCESS_LEVELS[level].label}`),
    ...Object.entries(access.users ?? {}).map(([id, level]) => `${db.users.find((u) => u.id === id)?.name ?? id}: ${ACCESS_LEVELS[level].label}`),
  ];
  return `กำหนดเฉพาะเอกสาร — ${parts.join(", ") || "เฉพาะผู้รับผิดชอบ"}`;
}

function DocAccessSummary({ db, doc }) {
  const custom = doc.access?.mode === "custom";
  const positions = db.positions
    .filter((p) => p.roleId !== "admin")
    .map((p) => [p, positionDocumentAccess(db, p, doc)])
    .filter(([, level]) => level !== "none");
  const userOverrides = custom ? Object.entries(doc.access.users ?? {}) : [];
  return (
    <div className="border rounded-3 p-2 small">
      <div className="fw-semibold mb-1">
        <i className={`bi ${custom ? "bi-shield-lock text-warning" : "bi-diagram-3"} me-1`} />
        ผู้ที่เข้าถึงได้ ({custom ? "กำหนดเฉพาะเอกสารนี้" : "ตามสิทธิ์ของหมวดหมู่"})
      </div>
      {positions.length === 0 && <div className="text-secondary">เฉพาะผู้รับผิดชอบ (ผู้ดูแลระบบเห็นเฉพาะข้อมูลเอกสาร)</div>}
      {positions.map(([p, level]) => (
        <div key={p.id} className="d-flex justify-content-between gap-2 py-1 border-top">
          <span>{p.name}</span>
          <AccessBadge level={level} />
        </div>
      ))}
      {userOverrides.map(([id, level]) => (
        <div key={id} className="d-flex justify-content-between gap-2 py-1 border-top">
          <span>
            <i className="bi bi-person me-1" />
            {db.users.find((u) => u.id === id)?.name ?? "(ผู้ใช้ถูกลบ)"}
          </span>
          <AccessBadge level={level} />
        </div>
      ))}
    </div>
  );
}

// 3.3 + เอกสารที่สร้างขึ้นสามารถกำหนดสิทธิ์ได้ (รายตำแหน่ง / รายบุคคล)
function DocAccessEditor({ db, category, ownerId, value, onChange }) {
  const positions = db.positions.filter((p) => p.roleId !== "admin");
  const staff = db.users.filter((u) => u.roleId !== "admin" && u.id !== ownerId);
  const inherited = (p) => (category ? positionCategoryAccess(p, category) : "none");

  const setMode = (mode) => {
    if (mode === "custom" && Object.keys(value.positions ?? {}).length === 0) {
      // เริ่มจากสิทธิ์ที่ได้รับจากหมวดหมู่ แล้วค่อยปรับเฉพาะเอกสารนี้
      onChange({ ...value, mode, positions: Object.fromEntries(positions.map((p) => [p.id, inherited(p)])) });
    } else onChange({ ...value, mode });
  };
  const setLevel = (group, id, level) => {
    const next = { ...(value[group] ?? {}) };
    if (level) next[id] = level;
    else delete next[id];
    onChange({ ...value, [group]: next });
  };

  return (
    <div className="border rounded-3 p-3 bg-light">
      <div className="fw-semibold small mb-2">
        <i className="bi bi-shield-lock me-1" />
        สิทธิ์การเข้าถึงเอกสารนี้
      </div>
      <div className="d-flex flex-wrap gap-3 mb-2">
        {[
          ["inherit", "ใช้สิทธิ์ตามหมวดหมู่"],
          ["custom", "กำหนดเฉพาะเอกสารนี้"],
        ].map(([mode, label]) => (
          <div key={mode} className="form-check">
            <input
              id={`doc-access-${mode}`}
              className="form-check-input"
              type="radio"
              checked={(value.mode ?? "inherit") === mode}
              onChange={() => setMode(mode)}
            />
            <label className="form-check-label small" htmlFor={`doc-access-${mode}`}>
              {label}
            </label>
          </div>
        ))}
      </div>
      <div className="table-responsive">
        <table className="table table-sm mb-2 bg-white">
          <thead>
            <tr>
              <th>ตำแหน่ง</th>
              <th>แผนก</th>
              <th style={{ width: 180 }}>สิทธิ์</th>
            </tr>
          </thead>
          <tbody>
            {positions.map((p) => (
              <tr key={p.id}>
                <td className="small">{p.name}</td>
                <td className="small text-secondary">{p.department}</td>
                <td>
                  {value.mode === "custom" ? (
                    <select
                      className="form-select form-select-sm"
                      value={value.positions?.[p.id] ?? "none"}
                      onChange={(e) => setLevel("positions", p.id, e.target.value)}
                    >
                      {ASSIGNABLE_LEVELS.map(([key, cfg]) => (
                        <option key={key} value={key}>
                          {cfg.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <AccessBadge level={inherited(p)} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {value.mode === "custom" && (
        <details className="small">
          <summary className="mb-2">กำหนดสิทธิ์รายบุคคลเพิ่มเติม ({Object.keys(value.users ?? {}).length})</summary>
          <table className="table table-sm bg-white mb-0">
            <tbody>
              {staff.map((u) => (
                <tr key={u.id}>
                  <td>
                    {u.name}
                    <div className="text-secondary">{db.positions.find((p) => p.id === u.positionId)?.name ?? u.department}</div>
                  </td>
                  <td style={{ width: 180 }}>
                    <select className="form-select form-select-sm" value={value.users?.[u.id] ?? ""} onChange={(e) => setLevel("users", u.id, e.target.value)}>
                      <option value="">ตามตำแหน่ง</option>
                      {ASSIGNABLE_LEVELS.map(([key, cfg]) => (
                        <option key={key} value={key}>
                          {cfg.label}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      <div className="form-text">ผู้รับผิดชอบเอกสารแก้ไขได้เสมอ (ต้องผ่านการอนุมัติ) · ผู้ดูแลระบบเห็นเฉพาะข้อมูลเอกสาร</div>
    </div>
  );
}

// Import ไฟล์: นำเข้าเอกสารหลายไฟล์พร้อมกัน (ตรวจสอบประเภทและขนาดทีละไฟล์)
function ImportFilesModal({ ctx, editableCats, defaultCategoryId, onClose }) {
  const { db, user, commit, persist, recordRemote, notify, log } = ctx;
  const [categoryId, setCategoryId] = useState(defaultCategoryId ?? "");
  const [ownerId, setOwnerId] = useState(user.id);
  const [reviewDate, setReviewDate] = useState(() => addDaysISO(365));
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const valid = items.filter((i) => !i.error);
  const [submitError, setSubmitError] = useState("");
  const autoApprove = canApproveDoc(db, user, { categoryId, access: defaultDocAccess(), status: "approved" });

  const addFiles = (list) =>
    setItems((prev) => [
      ...prev,
      ...Array.from(list).map((file) => ({
        id: uid(),
        file,
        name: file.name.replace(/\.[^.]+$/, ""),
        error: validateFile(file),
      })),
    ]);

  const submit = async () => {
    const category = db.categories.find((c) => c.id === categoryId);
    if (!category || !valid.length || !reviewDate) return;
    if (!autoApprove && !approversOf(db, category).length) {
      return setSubmitError("ยังไม่มีหัวหน้าหรือผู้บริหารที่อนุมัติเอกสารหมวดหมู่นี้ได้ กรุณาแจ้งผู้ดูแลระบบให้แต่งตั้งหัวหน้าแผนกก่อน");
    }
    setBusy(true);
    try {
      const prefix = `DOC-${category.codePrefix}-`;
      let next = Number(suggestCode(db, category).slice(prefix.length));
      const at = nowISO();
      const status = autoApprove ? "approved" : "pending";
      const docs = [];
      for (const item of valid) {
        const blobKey = uid();
        await fileStore.put(blobKey, item.file);
        docs.push({
          id: uid(),
          code: `${prefix}${String(next++).padStart(3, "0")}`,
          name: item.name.trim() || item.file.name,
          categoryId,
          ownerId,
          reviewDate,
          description: "",
          access: defaultDocAccess(),
          createdAt: at,
          createdBy: user.id,
          updatedAt: at,
          status,
          pendingChanges: null,
          review: autoApprove ? { by: user.id, at } : null,
          versions: [
            {
              version: 1,
              fileName: item.file.name,
              fileType: fileExt(item.file.name),
              fileSize: item.file.size,
              uploadedAt: at,
              uploadedBy: user.id,
              blobKey,
              note: "นำเข้าจากไฟล์",
              status,
              ...(autoApprove ? { reviewedBy: user.id, reviewedAt: at } : {}),
            },
          ],
        });
      }
      const entries = [
        log("DOC_IMPORT", category.name, `${docs.length} ไฟล์ (${docs[0].code} - ${docs[docs.length - 1].code})`),
        ...docs.map((d) => log("DOC_CREATE", `${d.code} ${d.name}`, "นำเข้าจากไฟล์")),
        autoApprove ? null : log("DOC_SUBMIT", category.name, `${docs.length} ไฟล์ ส่งให้หัวหน้าแผนกอนุมัติ`),
      ];
      // นำเข้าทีละไฟล์ ถ้าไฟล์ใดล้มเหลว เก็บเฉพาะไฟล์ที่สำเร็จ แล้วแจ้งไฟล์ที่ไม่สำเร็จ
      const saved = [];
      let failed = null;
      for (const [i, doc] of docs.entries()) {
        failed = await persist(() => api.documents.create(doc, valid[i].file));
        if (failed) {
          failed = `${valid[i].file.name}: ${failed}`;
          break;
        }
        saved.push(doc);
      }
      if (saved.length) {
        const keep = new Set(saved.map((d) => `${d.code} ${d.name}`));
        const savedEntries = entries.filter((e) => e && (e.action !== "DOC_CREATE" || keep.has(e.target)));
        commit((d) => addLogs({ ...d, documents: [...d.documents, ...saved] }, savedEntries));
        recordRemote(savedEntries.filter(Boolean));
        notify(autoApprove ? `นำเข้าเอกสาร ${saved.length} ไฟล์สำเร็จ` : `ส่ง ${saved.length} ไฟล์ให้หัวหน้าอนุมัติแล้ว`, autoApprove ? "success" : "info");
      }
      if (failed) {
        setItems((all) => all.filter((x) => !saved.some((d) => d.versions[0].fileName === x.file.name)));
        setSubmitError(failed);
        return setBusy(false);
      }
      onClose();
    } catch (err) {
      console.error(err);
      notify("นำเข้าไฟล์ไม่สำเร็จ", "danger");
      setBusy(false);
    }
  };

  return (
    <Modal
      size="lg"
      title="นำเข้าเอกสารหลายไฟล์ (Import ไฟล์)"
      onClose={onClose}
      footer={
        <>
          <span className="me-auto small text-secondary">
            พร้อมนำเข้า {valid.length} / {items.length} ไฟล์
          </span>
          <button type="button" className="btn btn-light" onClick={onClose}>
            ยกเลิก
          </button>
          <button type="button" className="btn btn-dark" disabled={busy || !valid.length || !categoryId} onClick={submit}>
            {busy && <span className="spinner-border spinner-border-sm me-2" />}
            {autoApprove ? `นำเข้า ${valid.length} ไฟล์` : `ส่ง ${valid.length} ไฟล์ให้หัวหน้าอนุมัติ`}
          </button>
        </>
      }
    >
      <UploadFlow autoApprove={autoApprove} approvers={approversOf(db, db.categories.find((c) => c.id === categoryId))} />
      {submitError && <div className="alert alert-danger small py-2">นำเข้าไม่สำเร็จ: {submitError}</div>}
      <div className="row g-3 mb-3">
        <div className="col-md-5">
          <label className="form-label small">หมวดหมู่ *</label>
          <select className="form-select" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            {editableCats.map((c) => (
              <option key={c.id} value={c.id}>
                {c.icon} {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="col-md-4">
          <label className="form-label small">ผู้รับผิดชอบ</label>
          <select className="form-select" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
            {db.users
              .filter((u) => u.active)
              .map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
          </select>
        </div>
        <div className="col-md-3">
          <label className="form-label small">วันที่ต้องตรวจทาน *</label>
          <input type="date" className="form-control" value={reviewDate} onChange={(e) => setReviewDate(e.target.value)} />
        </div>
      </div>
      <label
        className={`d-block border border-2 rounded-3 p-3 text-center mb-3 ${dragOver ? "border-primary bg-primary-subtle" : "bg-light"}`}
        style={{ borderStyle: "dashed", cursor: "pointer" }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          addFiles(e.dataTransfer.files);
        }}
      >
        <input
          type="file"
          multiple
          className="d-none"
          accept={ACCEPT_ATTR}
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <i className="bi bi-files fs-3 d-block" />
        <span className="small">ลากไฟล์หลายไฟล์มาวาง หรือคลิกเพื่อเลือก</span>
        <FileTypeHint perFile />
        <div className="small text-secondary">ระบบสร้างรหัสเอกสารให้อัตโนมัติ</div>
      </label>
      {items.length > 0 && (
        <div className="table-responsive">
          <table className="table table-sm">
            <thead>
              <tr>
                <th>ไฟล์</th>
                <th>ชื่อเอกสาร</th>
                <th>ผลตรวจสอบ</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  <td className="small">
                    <FileIcon type={fileExt(i.file.name)} /> {i.file.name}
                    <div className="text-secondary">{formatSize(i.file.size)}</div>
                  </td>
                  <td>
                    <input
                      className="form-control form-control-sm"
                      value={i.name}
                      disabled={!!i.error}
                      onChange={(e) => setItems((all) => all.map((x) => (x.id === i.id ? { ...x, name: e.target.value } : x)))}
                    />
                  </td>
                  <td className="small">{i.error ? <span className="text-danger">{i.error}</span> : <span className="text-success">พร้อมนำเข้า</span>}</td>
                  <td>
                    <button type="button" className="btn btn-sm btn-outline-secondary btn-icon" title="นำออก" onClick={() => setItems((all) => all.filter((x) => x.id !== i.id))}>
                      <i className="bi bi-x" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// การอนุมัติเอกสาร: พนักงานส่ง → หัวหน้าแผนกอนุมัติ/ไม่อนุมัติ
// ---------------------------------------------------------------------------

const APPROVAL_KINDS = {
  new: { label: "เอกสารใหม่", icon: "bi-file-earmark-plus" },
  version: { label: "ส่งแก้ไข (ไฟล์เวอร์ชันใหม่)", icon: "bi-layers" },
  changes: { label: "แก้ไขข้อมูลเอกสาร", icon: "bi-pencil-square" },
};

// รายการที่ผู้ใช้คนนี้ต้องอนุมัติ
function approvalQueue(ctx) {
  const { db, canApprove } = ctx;
  const items = [];
  for (const doc of db.documents) {
    if (!canApprove(doc)) continue;
    const pv = pendingVersion(doc);
    if (docStatus(doc) === "pending") {
      items.push({ id: `${doc.id}|new`, kind: "new", doc, version: pv ?? currentVersion(doc), by: doc.createdBy, at: pv?.uploadedAt ?? doc.updatedAt });
      continue;
    }
    if (docStatus(doc) !== "approved") continue;
    if (pv) items.push({ id: `${doc.id}|${pv.blobKey}`, kind: "version", doc, version: pv, by: pv.uploadedBy, at: pv.uploadedAt });
    if (doc.pendingChanges && !pv) items.push({ id: `${doc.id}|changes`, kind: "changes", doc, changes: doc.pendingChanges, by: doc.pendingChanges.by, at: doc.pendingChanges.at });
  }
  // ไม่ให้อนุมัติงานที่ตนเองเป็นผู้ส่ง (เช่น ส่งไว้ตอนเป็นพนักงาน แล้วภายหลังได้เป็นหัวหน้า)
  return items.filter((i) => i.by !== ctx.user.id).sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

// คำขอเพิ่มสิทธิ์หมวดหมู่ที่ผู้ใช้คนนี้อนุมัติได้ (หัวหน้าแผนกเจ้าของหมวดหมู่ / ผู้บริหาร)
const accessRequestQueue = (ctx) =>
  ctx.db.categories.flatMap((c) =>
    canApproveCategoryAccess(ctx.db, ctx.user, c) ? (c.pendingAccess ?? []).filter((r) => r.by !== ctx.user.id).map((r) => ({ category: c, request: r })) : [],
  );

// คำขอให้สิทธิ์เอกสารข้ามแผนกที่ผู้ใช้คนนี้อนุมัติได้ (ผู้บริหาร) · ไม่แสดงคำขอของตัวเอง
const shareRequestQueue = (ctx) => ctx.db.documents.filter((d) => d.pendingShare && d.pendingShare.by !== ctx.user.id && roleHas(ctx.db, ctx.user, "users.approve"));

// คำขอแต่งตั้งบทบาทที่ผู้ใช้คนนี้อนุมัติได้ (ผู้บริหาร)
const roleRequestQueue = (ctx) => ctx.db.users.filter((u) => u.pendingRole && canApproveRoleRequest(ctx.db, ctx.user, u));

// ผลการอนุมัติ: คืนเอกสารฉบับใหม่ และเวอร์ชันที่ต้องอัปเดตในฐานข้อมูล
function applyDecision(item, approve, reviewerId, note) {
  const { doc } = item;
  const at = nowISO();
  const review = { reviewedBy: reviewerId, reviewedAt: at, reviewNote: note };
  const changedVersions = [];
  const mark = (v, fields) => {
    const next = { ...v, ...fields, ...review };
    changedVersions.push(next);
    return next;
  };

  if (item.kind === "new") {
    const pick = item.version;
    const versions = doc.versions.map((v) => {
      if (v === pick) return mark(v, approve ? { status: "approved", version: 1 } : { status: "rejected" });
      return versionStatus(v) === "pending" ? mark(v, { status: "rejected" }) : v;
    });
    const nextDoc = { ...doc, status: approve ? "approved" : "rejected", review: { by: reviewerId, at, note }, versions: sortVersions(versions), ...(approve ? { updatedAt: at } : {}) };
    return { nextDoc, changedVersions };
  }
  if (item.kind === "version") {
    // เลขเวอร์ชันกำหนดตอนอนุมัติ = เวอร์ชันที่อนุมัติล่าสุด + 1 จึงเรียงต่อกันเสมอ
    const fields = approve ? { status: "approved", version: nextVersionNumber(doc) } : { status: "rejected" };
    const versions = sortVersions(doc.versions.map((v) => (v === item.version ? mark(v, fields) : v)));
    // การแก้ไขข้อมูลที่ส่งมาพร้อมไฟล์ ถือเป็นคำขอเดียวกัน: อนุมัติไฟล์ = อนุมัติการแก้ไข / ไม่อนุมัติไฟล์ = ไม่อนุมัติการแก้ไข
    const applied = approve && doc.pendingChanges ? { ...doc.pendingChanges.values, access: doc.pendingChanges.access } : {};
    return { nextDoc: { ...doc, ...applied, versions, pendingChanges: null, ...(approve ? { updatedAt: at } : {}) }, changedVersions };
  }
  const applied = approve ? { ...item.changes.values, access: item.changes.access, updatedAt: at } : {};
  return { nextDoc: { ...doc, ...applied, pendingChanges: null }, changedVersions };
}

function ApprovalsPage({ ctx }) {
  const { db, user, commit, remote, persist, recordRemote, notify, log, downloadDocument, openDocument } = ctx;
  const items = approvalQueue(ctx);
  const roleRequests = roleRequestQueue(ctx);
  const accessRequests = accessRequestQueue(ctx);
  const deptRequests = departmentRequestQueue(ctx);
  const shareRequests = shareRequestQueue(ctx);
  const shareList = (sh) => [
    ...Object.entries(sh.positions ?? {}).map(([id, level]) => ({ key: `p${id}`, label: `ตำแหน่ง ${db.positions.find((p) => p.id === id)?.name ?? "-"}`, dept: db.positions.find((p) => p.id === id)?.department, level })),
    ...Object.entries(sh.users ?? {}).map(([id, level]) => ({ key: `u${id}`, label: userName(id), dept: db.users.find((u) => u.id === id)?.department, level })),
  ];
  const decideShare = async (doc, approve) => {
    const sh = doc.pendingShare;
    const access = approve
      ? { ...(doc.access ?? defaultDocAccess()), mode: "custom", positions: { ...(doc.access?.positions ?? {}), ...sh.positions }, users: { ...(doc.access?.users ?? {}), ...sh.users } }
      : doc.access;
    const nextDoc = { ...doc, access, pendingShare: null };
    const failed = await persist(() => api.documents.update(nextDoc));
    if (failed) return notify(`บันทึกไม่สำเร็จ: ${failed}`, "danger");
    const entry = log(approve ? "SHARE_APPROVE" : "SHARE_REJECT", `${doc.code} ${doc.name}`, shareList(sh).map((x) => `${x.label}: ${ACCESS_LEVELS[x.level].label}`).join(", "));
    commit((d) => addLogs({ ...d, documents: d.documents.map((x) => (x.id === doc.id ? nextDoc : x)) }, entry));
    recordRemote([entry]);
    notify(approve ? `อนุมัติให้สิทธิ์ข้ามแผนกสำหรับ ${doc.code} แล้ว` : `ไม่อนุมัติการแชร์ ${doc.code}`, approve ? "success" : "secondary");
  };
  const [rejectingDept, setRejectingDept] = useState(null);
  const [deptReason, setDeptReason] = useState("");

  // อนุมัติ = สร้างแผนก + ตำแหน่งหัวหน้า/พนักงาน + หมวดหมู่เอกสารของแผนก + สิทธิ์ข้ามแผนก + บัญชีหัวหน้า ในครั้งเดียว
  const decideDepartment = async (req, approve, note = "") => {
    const at = nowISO();
    const mark = { status: approve ? "approved" : "rejected", reviewedBy: user.id, reviewedAt: at, reviewNote: note };
    if (!approve) {
      const failed = await persist(() => api.departments.decide({ ...req, ...mark }));
      if (failed) return notify(`บันทึกไม่สำเร็จ: ${failed}`, "danger");
      const entry = log("DEPT_REJECT", req.name, `ขอโดย ${userName(req.by)} · เหตุผล: ${note}`);
      commit((d) => addLogs({ ...d, departmentRequests: d.departmentRequests.map((r) => (r.id === req.id ? { ...r, ...mark } : r)) }, entry));
      recordRemote([entry]);
      return notify(`ไม่อนุมัติการสร้างแผนก ${req.name}`, "secondary");
    }
    if (db.departments.includes(req.name)) return notify(`อนุมัติไม่ได้: มีแผนก ${req.name} อยู่แล้ว`, "danger");
    if (db.categories.some((c) => c.codePrefix === req.codePrefix)) return notify(`อนุมัติไม่ได้: รหัสนำหน้า ${req.codePrefix} ถูกใช้แล้ว`, "danger");
    if (db.positions.some((p) => p.name === req.headPositionName || p.name === req.staffPositionName)) return notify("อนุมัติไม่ได้: ชื่อตำแหน่งซ้ำกับที่มีอยู่", "danger");
    const existing = req.head?.mode === "existing" ? db.users.find((u) => u.id === req.head.userId) : null;
    if (req.head?.mode === "existing" && (!existing || !existing.active || existing.roleId !== "operator")) return notify("อนุมัติไม่ได้: ผู้ใช้ที่เสนอเป็นหัวหน้าไม่พร้อมแล้ว", "danger");
    if (req.head?.mode === "new" && db.users.some((u) => u.username.toLowerCase() === req.head.username.toLowerCase())) return notify("อนุมัติไม่ได้: ชื่อผู้ใช้ของหัวหน้าถูกใช้แล้ว", "danger");

    const headPos = { id: uid(), name: req.headPositionName, roleId: "manager", department: req.name, description: `หัวหน้า ${req.name}`, categoryAccess: {} };
    const staffPos = { id: uid(), name: req.staffPositionName, roleId: "operator", department: req.name, description: `พนักงาน ${req.name}`, categoryAccess: {} };
    const category = { id: uid(), name: req.categoryName, codePrefix: req.codePrefix, icon: "📁", color: "#3B82F6", department: req.name, description: `เอกสารของ${req.name}`, userPermissions: {}, pendingAccess: [], confidential: !!req.confidential };
    const granted = (req.access ?? [])
      .map((a) => {
        const p = db.positions.find((x) => x.id === a.positionId);
        return p ? { ...p, categoryAccess: { ...(p.categoryAccess ?? {}), [category.id]: a.level } } : null;
      })
      .filter(Boolean);
    const headUser = existing ? { ...existing, positionId: headPos.id, roleId: "manager", department: req.name, pendingRole: null } : null;
    const newUser =
      req.head?.mode === "new"
        ? { id: uid(), username: req.head.username, name: req.head.name, positionId: headPos.id, roleId: "manager", department: req.name, passwordHash: req.head.passwordHash, active: true, createdAt: at, lastLoginAt: null, mustChangePassword: true, pendingRole: null }
        : null;

    const failed = await persist(async () => {
      await api.departments.create(req.name);
      await api.positions.create(headPos);
      await api.positions.create(staffPos);
      await api.categories.create(category);
      for (const p of granted) await api.positions.update(p);
      if (headUser) await api.users.update(userPayload(headUser));
      if (newUser) await api.users.createWithHash(newUser);
      await api.departments.decide({ ...req, ...mark });
    });
    if (failed) return notify(`สร้างแผนกไม่สำเร็จ: ${failed}`, "danger");
    const entry = log("DEPT_APPROVE", req.name, `ตำแหน่ง ${headPos.name}, ${staffPos.name} · หมวดหมู่ ${category.name} · ขอโดย ${userName(req.by)}`);
    commit((d) =>
      addLogs(
        {
          ...d,
          departments: [...d.departments, req.name],
          positions: [...d.positions.map((p) => granted.find((g) => g.id === p.id) ?? p), headPos, staffPos],
          categories: [...d.categories, category],
          users: [...d.users.map((u) => (headUser && u.id === headUser.id ? headUser : u)), ...(newUser ? [newUser] : [])],
          departmentRequests: d.departmentRequests.map((r) => (r.id === req.id ? { ...r, ...mark } : r)),
        },
        entry,
      ),
    );
    recordRemote([entry]);
    notify(`สร้างแผนก ${req.name} แล้ว — เพิ่มผู้ใช้เข้าแผนกได้ที่เมนู "ผู้ใช้งาน"`, "success");
  };
  const targetName = (r) =>
    r.type === "user" ? userName(r.targetId) : `ตำแหน่ง ${db.positions.find((p) => p.id === r.targetId)?.name ?? "(ถูกลบ)"}`;

  const decideAccess = ({ category, request }, approve) => {
    const nextCategory = { ...category, pendingAccess: (category.pendingAccess ?? []).filter((r) => r.id !== request.id) };
    let nextPosition = null;
    if (approve && request.type === "user") {
      const userPermissions = { ...category.userPermissions };
      if (request.level) userPermissions[request.targetId] = request.level;
      else delete userPermissions[request.targetId];
      nextCategory.userPermissions = userPermissions;
    }
    if (approve && request.type === "position") {
      const position = db.positions.find((p) => p.id === request.targetId);
      if (position) {
        const categoryAccess = { ...position.categoryAccess };
        if (request.level) categoryAccess[category.id] = request.level;
        else delete categoryAccess[category.id];
        nextPosition = { ...position, categoryAccess };
      }
    }
    const entry = log(approve ? "ACCESS_APPROVE" : "ACCESS_REJECT", category.name, `${targetName(request)}: ${ACCESS_LEVELS[request.from].label} → ${ACCESS_LEVELS[request.to].label} · ขอโดย ${userName(request.by)}`);
    commit((d) =>
      addLogs(
        {
          ...d,
          categories: d.categories.map((c) => (c.id === category.id ? nextCategory : c)),
          positions: nextPosition ? d.positions.map((p) => (p.id === nextPosition.id ? nextPosition : p)) : d.positions,
        },
        entry,
      ),
    );
    remote(async () => {
      await api.categories.update(nextCategory);
      if (nextPosition) await api.positions.update(nextPosition);
    });
    recordRemote([entry]);
    notify(approve ? `อนุมัติสิทธิ์ ${category.name} ให้ ${targetName(request)} แล้ว` : "ไม่อนุมัติคำขอเพิ่มสิทธิ์", approve ? "success" : "secondary");
  };

  const decideRole = (target, approve) => {
    const req = target.pendingRole;
    // เช็กอีกครั้งตอนอนุมัติ เผื่อตำแหน่งถูกแก้หรือหัวหน้าแผนกครบแล้ว
    const after = req.positionId && db.positions.some((p) => p.id === req.positionId) ? resolveAssignment(db, req) : req;
    if (approve) {
      const blocked = managerLimitError(db, target.id, after);
      if (blocked) return notify(`อนุมัติไม่ได้: ${blocked}`, "danger");
    }
    const next = approve
      ? { ...target, positionId: after.positionId, roleId: after.roleId, department: after.department, active: req.activate ? true : target.active, pendingRole: null }
      : { ...target, pendingRole: null };
    const entry = log(approve ? "ROLE_APPROVE" : "ROLE_REJECT", target.username, `${assignmentLabel(db, after)} · ขอโดย ${userName(req.by)}`);
    commit((d) => addLogs({ ...d, users: d.users.map((u) => (u.id === target.id ? next : u)) }, entry));
    remote(() => api.users.update(userPayload(next)));
    recordRemote([entry]);
    notify(approve ? `แต่งตั้ง ${target.name} เป็น ${assignmentLabel(db, after)} แล้ว` : `ไม่อนุมัติการแต่งตั้ง ${target.name}`, approve ? "success" : "secondary");
  };
  const [busyId, setBusyId] = useState(null);
  const [rejecting, setRejecting] = useState(null);
  const [reason, setReason] = useState("");
  const userName = (id) => db.users.find((u) => u.id === id)?.name ?? "(ผู้ใช้ถูกลบ)";
  const catName = (id) => db.categories.find((c) => c.id === id)?.name ?? "-";

  const decide = async (item, approve, note = "") => {
    if (approve && item.kind === "changes") {
      const code = item.changes.values.code;
      if (db.documents.some((d) => d.id !== item.doc.id && d.code.toUpperCase() === code.toUpperCase())) {
        return notify(`อนุมัติไม่ได้: รหัส ${code} ถูกใช้กับเอกสารอื่นแล้ว`, "danger");
      }
    }
    setBusyId(item.id);
    const { nextDoc, changedVersions } = applyDecision(item, approve, user.id, note);
    const failed = await persist(async () => {
      for (const v of changedVersions) await api.documents.updateVersion(v);
      await api.documents.update(nextDoc);
    });
    setBusyId(null);
    if (failed) return notify(`บันทึกผลการอนุมัติไม่สำเร็จ: ${failed}`, "danger");
    const version = changedVersions.find((v) => v.blobKey === item.version?.blobKey);
    const detail = [APPROVAL_KINDS[item.kind].label, version ? `v${version.version} · ${version.fileName}` : "", note ? `เหตุผล: ${note}` : ""].filter(Boolean).join(" · ");
    const entry = log(approve ? "DOC_APPROVE" : "DOC_REJECT", `${nextDoc.code} ${nextDoc.name}`, detail);
    commit((d) => addLogs({ ...d, documents: d.documents.map((x) => (x.id === nextDoc.id ? nextDoc : x)) }, entry));
    recordRemote([entry]);
    notify(approve ? `อนุมัติ ${nextDoc.code} แล้ว${version ? ` — เวอร์ชันปัจจุบันคือ v${version.version}` : ""}` : `ไม่อนุมัติ ${nextDoc.code} แล้ว`, approve ? "success" : "secondary");
  };

  const changeList = (doc, changes) => {
    const { values, fields = [], accessChanged } = changes;
    const labels = { code: "รหัส", name: "ชื่อ", categoryId: "หมวดหมู่", ownerId: "ผู้รับผิดชอบ", reviewDate: "วันที่ตรวจทาน", description: "รายละเอียด" };
    const show = { categoryId: catName, ownerId: userName, reviewDate: formatDate };
    return (
      <ul className="mb-0 ps-3">
        {Object.entries(labels)
          .filter(([, label]) => fields.includes(label))
          .map(([k, label]) => (
            <li key={k}>
              {label}: <span className="text-secondary text-decoration-line-through">{(show[k] ?? String)(doc[k] || "-")}</span> → {(show[k] ?? String)(values[k] || "-")}
            </li>
          ))}
        {accessChanged && <li>สิทธิ์เอกสาร: {describeDocAccess(db, changes.access)}</li>}
      </ul>
    );
  };

  const describe = (item) => {
    if (item.kind !== "changes") {
      const v = item.version;
      return (
        <>
          <FileIcon type={v?.fileType} /> {v?.fileName} <span className="text-secondary">({formatSize(v?.fileSize)})</span>
          {item.kind === "version" && (
            <div className="text-secondary">
              v{currentVersion(item.doc)?.version} → v{nextVersionNumber(item.doc)} {v?.note && `· ${v.note}`}
            </div>
          )}
          {item.kind === "version" && item.doc.pendingChanges && <div className="mt-1 small">{changeList(item.doc, item.doc.pendingChanges)}</div>}
          {item.kind === "new" && item.doc.access?.mode === "custom" && (
            <div className="text-warning-emphasis mt-1">
              <i className="bi bi-shield-lock me-1" />
              ผู้ส่งกำหนดสิทธิ์เฉพาะเอกสาร: {describeDocAccess(db, item.doc.access)}
            </div>
          )}
        </>
      );
    }
    return changeList(item.doc, item.changes);
  };

  return (
    <>
      <PageHeader icon="bi-check2-square" title="รออนุมัติ" subtitle="เอกสารที่รอให้คุณอนุมัติก่อนเผยแพร่ และคำขอแต่งตั้งบทบาท (สำหรับผู้บริหาร)" />
      {shareRequests.length > 0 && (
        <div className="card shadow-sm border-0 mb-3">
          <div className="card-header bg-white fw-semibold">
            <i className="bi bi-share me-2" />
            คำขอให้สิทธิ์เอกสารข้ามแผนก ({shareRequests.length})
          </div>
          <div className="table-responsive">
            <table className="table align-middle mb-0">
              <thead>
                <tr>
                  <th>เอกสาร</th>
                  <th>ให้สิทธิ์แก่</th>
                  <th>ผู้ขอ</th>
                  <th className="text-end">การกระทำ</th>
                </tr>
              </thead>
              <tbody>
                {shareRequests.map((d) => (
                  <tr key={d.id}>
                    <td>
                      <button type="button" className="btn btn-link p-0 text-start text-decoration-none" onClick={() => openDocument(d)}>
                        <div className="fw-medium">{d.name}</div>
                      </button>
                      <div className="small text-secondary">
                        {d.code} · {catName(d.categoryId)}
                      </div>
                    </td>
                    <td className="small">
                      {shareList(d.pendingShare).map((x) => (
                        <div key={x.key}>
                          {x.label} <span className="text-secondary">({x.dept ?? "-"})</span> <AccessBadge level={x.level} />
                        </div>
                      ))}
                    </td>
                    <td className="small">
                      {userName(d.pendingShare.by)}
                      <div className="text-secondary">{formatDateTime(d.pendingShare.at)}</div>
                    </td>
                    <td className="text-end text-nowrap">
                      <button type="button" className="btn btn-sm btn-outline-danger me-1" onClick={() => decideShare(d, false)}>
                        ไม่อนุมัติ
                      </button>
                      <button type="button" className="btn btn-sm btn-success" onClick={() => decideShare(d, true)}>
                        อนุมัติ
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {deptRequests.length > 0 && (
        <div className="card shadow-sm border-0 mb-3">
          <div className="card-header bg-white fw-semibold">
            <i className="bi bi-building-add me-2" />
            คำขอสร้างแผนกใหม่ ({deptRequests.length})
          </div>
          <div className="table-responsive">
            <table className="table align-middle mb-0">
              <thead>
                <tr>
                  <th>แผนก</th>
                  <th>ตำแหน่งและหัวหน้า</th>
                  <th>สิทธิ์ข้ามแผนก</th>
                  <th>ผู้ขอ</th>
                  <th className="text-end">การกระทำ</th>
                </tr>
              </thead>
              <tbody>
                {deptRequests.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <div className="fw-medium">{r.name}</div>
                      <div className="small text-secondary">
                        รหัส {r.codePrefix}
                        {r.confidential && " · เอกสารลับ"}
                      </div>
                    </td>
                    <td className="small">
                      {r.headPositionName} / {r.staffPositionName}
                      <div className="text-secondary">
                        {r.head?.mode === "existing" ? `หัวหน้า: ${userName(r.head.userId)}` : r.head?.mode === "new" ? `หัวหน้า: ${r.head.name} (บัญชีใหม่)` : "ยังไม่กำหนดคนเป็นหัวหน้า"}
                      </div>
                    </td>
                    <td className="small">
                      {(r.access ?? []).length === 0 && <span className="text-secondary">ไม่มี</span>}
                      {(r.access ?? []).map((a) => (
                        <div key={a.positionId}>
                          {db.positions.find((p) => p.id === a.positionId)?.name ?? "-"} <AccessBadge level={a.level} />
                        </div>
                      ))}
                    </td>
                    <td className="small">
                      {userName(r.by)}
                      <div className="text-secondary">{formatDateTime(r.at)}</div>
                    </td>
                    <td className="text-end text-nowrap">
                      <button type="button" className="btn btn-sm btn-outline-danger me-1" onClick={() => setRejectingDept(r)}>
                        ไม่อนุมัติ
                      </button>
                      <button type="button" className="btn btn-sm btn-success" onClick={() => decideDepartment(r, true)}>
                        อนุมัติ
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {rejectingDept && (
        <Modal
          title={`ไม่อนุมัติแผนก ${rejectingDept.name}`}
          onClose={() => setRejectingDept(null)}
          footer={
            <>
              <button type="button" className="btn btn-light" onClick={() => setRejectingDept(null)}>
                ยกเลิก
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={!deptReason.trim()}
                onClick={() => {
                  decideDepartment(rejectingDept, false, deptReason.trim());
                  setRejectingDept(null);
                  setDeptReason("");
                }}
              >
                ยืนยันไม่อนุมัติ
              </button>
            </>
          }
        >
          <label className="form-label small">เหตุผล (แจ้งกลับผู้ดูแลระบบ) *</label>
          <textarea id="dept-reject-reason" className="form-control" rows={3} value={deptReason} onChange={(e) => setDeptReason(e.target.value)} />
        </Modal>
      )}
      {accessRequests.length > 0 && (
        <div className="card shadow-sm border-0 mb-3">
          <div className="card-header bg-white fw-semibold">
            <i className="bi bi-shield-plus me-2" />
            คำขอเพิ่มสิทธิ์เข้าถึงหมวดหมู่ของแผนกคุณ ({accessRequests.length})
          </div>
          <div className="table-responsive">
            <table className="table align-middle mb-0">
              <thead>
                <tr>
                  <th>หมวดหมู่</th>
                  <th>ให้กับ</th>
                  <th>สิทธิ์</th>
                  <th>ผู้ขอ</th>
                  <th>ขอเมื่อ</th>
                  <th className="text-end">การกระทำ</th>
                </tr>
              </thead>
              <tbody>
                {accessRequests.map((item) => (
                  <tr key={item.request.id}>
                    <td className="small">
                      {item.category.icon} {item.category.name}
                    </td>
                    <td className="small">{targetName(item.request)}</td>
                    <td className="small text-nowrap">
                      <AccessBadge level={item.request.from} /> <i className="bi bi-arrow-right mx-1" /> <AccessBadge level={item.request.to} />
                    </td>
                    <td className="small">{userName(item.request.by)}</td>
                    <td className="small text-nowrap">{formatDateTime(item.request.at)}</td>
                    <td className="text-end text-nowrap">
                      <button type="button" className="btn btn-sm btn-outline-danger me-1" onClick={() => decideAccess(item, false)}>
                        ไม่อนุมัติ
                      </button>
                      <button type="button" className="btn btn-sm btn-success" onClick={() => decideAccess(item, true)}>
                        อนุมัติ
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {roleHas(db, user, "users.approve") && (
        <div className="card shadow-sm border-0 mb-3">
          <div className="card-header bg-white fw-semibold">
            <i className="bi bi-person-check me-2" />
            คำขอแต่งตั้ง/เปลี่ยนบทบาท หัวหน้า · ผู้บริหาร · ผู้ดูแลระบบ ({roleRequests.length})
          </div>
          <div className="table-responsive">
            <table className="table align-middle mb-0">
              <thead>
                <tr>
                  <th>บุคลากร</th>
                  <th>ปัจจุบัน</th>
                  <th>ขอเปลี่ยนเป็น</th>
                  <th>ผู้ขอ</th>
                  <th>ขอเมื่อ</th>
                  <th className="text-end">การกระทำ</th>
                </tr>
              </thead>
              <tbody>
                {roleRequests.length === 0 && <EmptyRow colSpan={6} text="ไม่มีคำขอแต่งตั้ง" />}
                {roleRequests.map((u) => (
                  <tr key={u.id}>
                    <td>
                      {u.name}
                      <div className="small">
                        <code>{u.username}</code>
                        {u.pendingRole.activate && <span className="badge text-bg-light border ms-1">บัญชีใหม่</span>}
                      </div>
                    </td>
                    <td className="small">{u.pendingRole.activate ? "-" : assignmentLabel(db, u)}</td>
                    <td className="small fw-medium">{assignmentLabel(db, u.pendingRole)}</td>
                    <td className="small">{userName(u.pendingRole.by)}</td>
                    <td className="small text-nowrap">{formatDateTime(u.pendingRole.at)}</td>
                    <td className="text-end text-nowrap">
                      <button type="button" className="btn btn-sm btn-outline-danger me-1" onClick={() => decideRole(u, false)}>
                        ไม่อนุมัติ
                      </button>
                      <button type="button" className="btn btn-sm btn-success" onClick={() => decideRole(u, true)}>
                        อนุมัติ
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <div className="card shadow-sm border-0">
        <div className="card-header bg-white small text-secondary">รออนุมัติ {items.length} รายการ</div>
        <div className="table-responsive">
          <table className="table align-middle mb-0">
            <thead>
              <tr>
                <th>ประเภท</th>
                <th>เอกสาร</th>
                <th>รายละเอียด</th>
                <th>ผู้ส่ง</th>
                <th>ส่งเมื่อ</th>
                <th className="text-end">การกระทำ</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && <EmptyRow colSpan={6} text="ไม่มีรายการรออนุมัติ" />}
              {items.map((item) => (
                <tr key={item.id}>
                  <td className="small text-nowrap">
                    <i className={`bi ${APPROVAL_KINDS[item.kind].icon} me-1`} />
                    {APPROVAL_KINDS[item.kind].label}
                  </td>
                  <td>
                    <button type="button" className="btn btn-link p-0 text-start text-decoration-none" onClick={() => openDocument(item.doc)}>
                      <div className="fw-medium">{item.doc.name}</div>
                    </button>
                    <div className="small text-secondary">
                      {item.doc.code} · {catName(item.doc.categoryId)}
                    </div>
                  </td>
                  <td className="small">{describe(item)}</td>
                  <td className="small">{userName(item.by)}</td>
                  <td className="small text-nowrap">{formatDateTime(item.at)}</td>
                  <td className="text-end text-nowrap">
                    {item.version && (
                      <button type="button" className="btn btn-sm btn-outline-success btn-icon me-1" title="ดาวน์โหลดไฟล์เพื่อตรวจ" onClick={() => downloadDocument(item.doc, item.version)}>
                        <i className="bi bi-download" />
                      </button>
                    )}
                    <button type="button" className="btn btn-sm btn-outline-danger me-1" disabled={busyId === item.id} onClick={() => setRejecting(item)}>
                      ไม่อนุมัติ
                    </button>
                    <button type="button" className="btn btn-sm btn-success" disabled={busyId === item.id} onClick={() => decide(item, true)}>
                      {busyId === item.id ? <span className="spinner-border spinner-border-sm" /> : "อนุมัติ"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {rejecting && (
        <Modal
          title={`ไม่อนุมัติ ${rejecting.doc.code}`}
          onClose={() => setRejecting(null)}
          footer={
            <>
              <button type="button" className="btn btn-light" onClick={() => setRejecting(null)}>
                ยกเลิก
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={!reason.trim()}
                onClick={() => {
                  decide(rejecting, false, reason.trim());
                  setRejecting(null);
                  setReason("");
                }}
              >
                ยืนยันไม่อนุมัติ
              </button>
            </>
          }
        >
          <label className="form-label small">เหตุผล (แจ้งกลับไปยังผู้ส่ง) *</label>
          <textarea className="form-control" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="เช่น ข้อมูลในตารางหน้า 2 ไม่ถูกต้อง" />
        </Modal>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// แผนก: ผู้ดูแลระบบขอสร้างแผนกใหม่ → ผู้บริหารอนุมัติ → แผนก ตำแหน่ง และหมวดหมู่เอกสารถูกสร้างพร้อมกัน
// ---------------------------------------------------------------------------

const DEPT_STATUS = {
  pending: { label: "รอผู้บริหารอนุมัติ", badge: "warning" },
  approved: { label: "อนุมัติแล้ว", badge: "success" },
  rejected: { label: "ไม่อนุมัติ", badge: "danger" },
};
// สิทธิ์ข้ามแผนกที่กำหนดได้ตอนขอสร้างแผนก (ไม่ให้สิทธิ์แก้ไขข้ามแผนก)
const CROSS_DEPT_LEVELS = ["none", "read", "download"];

// คำขอสร้างแผนกที่ผู้ใช้คนนี้อนุมัติได้ (ผู้บริหาร) · ไม่แสดงคำขอของตัวเอง
const departmentRequestQueue = (ctx) =>
  (ctx.db.departmentRequests ?? []).filter((r) => r.status === "pending" && r.by !== ctx.user.id && roleHas(ctx.db, ctx.user, "users.approve"));

// ใครนอกแผนกนี้เห็น/ใช้งานหมวดหมู่ของแผนกได้บ้าง (รวมสิทธิ์ที่กำหนดให้ตำแหน่ง)
function crossDeptVisibility(db, department) {
  const cats = db.categories.filter((c) => c.department === department);
  const rank = (l) => ACCESS_LEVELS[l].rank;
  return db.positions
    .filter((p) => p.roleId !== "admin" && p.department !== department)
    .map((p) => ({ position: p, level: cats.reduce((best, c) => (rank(positionCategoryAccess(p, c)) > rank(best) ? positionCategoryAccess(p, c) : best), "none") }))
    .filter((x) => x.level !== "none" && x.level !== "meta");
}

function DepartmentsPage({ ctx }) {
  const { db, user, commit, persist, notify } = ctx;
  const [formOpen, setFormOpen] = useState(false);
  const requests = [...(db.departmentRequests ?? [])].sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const userName = (id) => db.users.find((u) => u.id === id)?.name ?? "-";

  const cancel = async (r) => {
    const failed = await persist(() => api.departments.cancel(r.id));
    if (failed) return notify(`ยกเลิกไม่สำเร็จ: ${failed}`, "danger");
    commit((d) => ({ ...d, departmentRequests: d.departmentRequests.filter((x) => x.id !== r.id) }));
    notify(`ยกเลิกคำขอสร้างแผนก ${r.name} แล้ว`, "secondary");
  };

  return (
    <>
      <PageHeader
        icon="bi-building"
        title="แผนก"
        subtitle="ขอสร้างแผนกใหม่ พร้อมกำหนดหัวหน้าและสิทธิ์ข้ามแผนก · ต้องให้ผู้บริหารอนุมัติก่อนจึงจะสร้างแผนกได้"
        actions={
          <button type="button" className="btn btn-dark" onClick={() => setFormOpen(true)}>
            <i className="bi bi-building-add me-1" />
            ขอสร้างแผนก
          </button>
        }
      />

      {requests.length > 0 && (
        <div className="card shadow-sm border-0 mb-3">
          <div className="card-header bg-white fw-semibold">คำขอสร้างแผนก</div>
          <div className="table-responsive">
            <table className="table align-middle mb-0">
              <thead>
                <tr>
                  <th>แผนก</th>
                  <th>หัวหน้า</th>
                  <th>ผู้ขอ</th>
                  <th>สถานะ</th>
                  <th className="text-end" />
                </tr>
              </thead>
              <tbody>
                {requests.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <div className="fw-medium">{r.name}</div>
                      <div className="small text-secondary">{formatDateTime(r.at)}</div>
                    </td>
                    <td className="small">
                      {r.headPositionName}
                      <div className="text-secondary">
                        {r.head?.mode === "existing" ? userName(r.head.userId) : r.head?.mode === "new" ? `${r.head.name} (บัญชีใหม่)` : "ยังไม่กำหนดคน"}
                      </div>
                    </td>
                    <td className="small">{userName(r.by)}</td>
                    <td>
                      <span className={`badge text-bg-${DEPT_STATUS[r.status].badge}`}>{DEPT_STATUS[r.status].label}</span>
                      {r.reviewNote && <div className="small text-danger mt-1">เหตุผล: {r.reviewNote}</div>}
                    </td>
                    <td className="text-end">
                      {r.status === "pending" && r.by === user.id && (
                        <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => cancel(r)}>
                          ยกเลิกคำขอ
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="card shadow-sm border-0">
        <div className="card-header bg-white fw-semibold">แผนกทั้งหมด ({db.departments.length})</div>
        <div className="table-responsive">
          <table className="table align-middle mb-0">
            <thead>
              <tr>
                <th>แผนก</th>
                <th>หัวหน้า</th>
                <th className="text-center">คน</th>
                <th>ใครนอกแผนกเห็นได้</th>
                <th className="text-end" />
              </tr>
            </thead>
            <tbody>
              {db.departments.map((dept) => {
                const members = db.users.filter((u) => u.department === dept && u.active);
                const heads = members.filter((u) => u.roleId === "manager");
                const visible = crossDeptVisibility(db, dept);
                return (
                  <tr key={dept}>
                    <td className="fw-medium">{dept}</td>
                    <td className="small">{heads.length ? heads.map((h) => h.name).join(", ") : <span className="text-secondary">ยังไม่มีหัวหน้า (ผู้บริหารอนุมัติแทน)</span>}</td>
                    <td className="text-center">{members.length}</td>
                    <td className="small">
                      {visible.length === 0 && <span className="text-secondary">ไม่มี</span>}
                      {visible.slice(0, 3).map((x) => (
                        <div key={x.position.id}>
                          {x.position.name} <AccessBadge level={x.level} />
                        </div>
                      ))}
                      {visible.length > 3 && <div className="text-secondary">และอีก {visible.length - 3} ตำแหน่ง</div>}
                    </td>
                    <td className="text-end text-nowrap">
                      <button type="button" className="btn btn-sm btn-outline-primary me-1" onClick={() => navigate("users", { newDept: dept })}>
                        <i className="bi bi-person-plus me-1" />
                        เพิ่มผู้ใช้
                      </button>
                      <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => navigate("access")}>
                        ปรับสิทธิ์
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      {formOpen && <DepartmentFormModal ctx={ctx} onClose={() => setFormOpen(false)} />}
    </>
  );
}

function DepartmentFormModal({ ctx, onClose }) {
  const { db, user, commit, persist, recordRemote, notify, log } = ctx;
  const [name, setName] = useState("");
  const [codePrefix, setCodePrefix] = useState("");
  const [confidential, setConfidential] = useState(false);
  const [headPositionName, setHeadPositionName] = useState("");
  const [staffPositionName, setStaffPositionName] = useState("");
  const [headMode, setHeadMode] = useState("none"); // none | existing | new
  const [headUserId, setHeadUserId] = useState("");
  const [newHead, setNewHead] = useState({ username: "", name: "", password: "" });
  const [access, setAccess] = useState({}); // positionId -> level
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const trimmed = name.trim();
  const candidates = db.users.filter((u) => u.active && u.roleId === "operator" && !u.pendingRole);
  const otherPositions = db.positions.filter((p) => p.roleId !== "admin");

  const submit = async (e) => {
    e.preventDefault();
    const v = { name: trimmed, prefix: codePrefix.trim().toUpperCase(), head: headPositionName.trim() || `หัวหน้า${trimmed}`, staff: staffPositionName.trim() || `พนักงาน${trimmed}` };
    const errs = {};
    const pending = (db.departmentRequests ?? []).filter((r) => r.status === "pending");
    if (!v.name) errs.name = "กรุณากรอกชื่อแผนก";
    else if (db.departments.includes(v.name) || pending.some((r) => r.name === v.name)) errs.name = "มีแผนกหรือคำขอชื่อนี้อยู่แล้ว";
    if (!/^[A-Z0-9]{2,6}$/.test(v.prefix)) errs.codePrefix = "ใช้ตัวอักษรอังกฤษ/ตัวเลข 2-6 ตัว (ใช้นำหน้ารหัสเอกสาร)";
    else if (db.categories.some((c) => c.codePrefix === v.prefix) || pending.some((r) => r.codePrefix === v.prefix)) errs.codePrefix = "รหัสนำหน้านี้ถูกใช้แล้ว";
    if (db.positions.some((p) => p.name === v.head || p.name === v.staff) || v.head === v.staff) errs.positions = "ชื่อตำแหน่งซ้ำกับที่มีอยู่";
    if (headMode === "existing" && !headUserId) errs.head = "กรุณาเลือกผู้ใช้ที่จะเป็นหัวหน้า";
    if (headMode === "new") {
      if (!/^[a-zA-Z0-9._-]{3,30}$/.test(newHead.username)) errs.head = "ชื่อผู้ใช้ใช้ a-z, 0-9, . _ - ยาว 3-30 ตัว";
      else if (db.users.some((u) => u.username.toLowerCase() === newHead.username.toLowerCase())) errs.head = "ชื่อผู้ใช้นี้ถูกใช้แล้ว";
      else if (!newHead.name.trim()) errs.head = "กรุณากรอกชื่อ-นามสกุลหัวหน้า";
      else if (newHead.password.length < 8) errs.head = "รหัสผ่านชั่วคราวต้องมีอย่างน้อย 8 ตัวอักษร";
    }
    setErrors(errs);
    if (Object.keys(errs).length) return;

    setSaving(true);
    const request = {
      id: uid(),
      name: v.name,
      status: "pending",
      by: user.id,
      at: nowISO(),
      codePrefix: v.prefix,
      categoryName: `เอกสาร${v.name}`,
      confidential,
      headPositionName: v.head,
      staffPositionName: v.staff,
      head:
        headMode === "existing"
          ? { mode: "existing", userId: headUserId }
          : headMode === "new"
            ? { mode: "new", username: newHead.username.trim(), name: newHead.name.trim(), passwordHash: await getBcrypt().hash(newHead.password, 10) }
            : { mode: "none" },
      access: Object.entries(access).filter(([, level]) => level && level !== "none").map(([positionId, level]) => ({ positionId, level })),
    };
    const failed = await persist(() => api.departments.request(request));
    if (failed) {
      setSaving(false);
      return setErrors({ submit: failed });
    }
    const entry = log("DEPT_REQUEST", v.name, `หัวหน้า: ${v.head} · สิทธิ์ข้ามแผนก ${request.access.length} ตำแหน่ง — รอผู้บริหารอนุมัติ`);
    commit((d) => addLogs({ ...d, departmentRequests: [...(d.departmentRequests ?? []), request] }, entry));
    recordRemote([entry]);
    notify(`ส่งคำขอสร้างแผนก ${v.name} ให้ผู้บริหารอนุมัติแล้ว`, "info");
    onClose();
  };

  const bad = (k) => (errors[k] ? "is-invalid" : "");

  return (
    <Modal
      size="lg"
      title="ขอสร้างแผนกใหม่"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-light" onClick={onClose}>
            ยกเลิก
          </button>
          <button type="submit" form="dept-form" className="btn btn-dark" disabled={saving}>
            {saving ? <span className="spinner-border spinner-border-sm me-2" /> : <i className="bi bi-send me-1" />}
            ส่งให้ผู้บริหารอนุมัติ
          </button>
        </>
      }
    >
      <form id="dept-form" onSubmit={submit} noValidate autoComplete="off">
        {errors.submit && <div className="alert alert-danger small py-2">ส่งคำขอไม่สำเร็จ: {errors.submit}</div>}
        <div className="alert alert-info small py-2">
          <i className="bi bi-info-circle me-1" />
          แผนกจะถูกสร้างหลังผู้บริหารอนุมัติ พร้อมตำแหน่งหัวหน้า ตำแหน่งพนักงาน และหมวดหมู่เอกสารของแผนก
        </div>
        <div className="row g-3">
          <div className="col-md-6">
            <label className="form-label small">ชื่อแผนก *</label>
            <input id="dept-name" className={`form-control ${bad("name")}`} value={name} onChange={(e) => setName(e.target.value)} placeholder="เช่น ฝ่ายซ่อมบำรุง" />
            <div className="invalid-feedback">{errors.name}</div>
          </div>
          <div className="col-md-6">
            <label className="form-label small">รหัสนำหน้าเอกสาร *</label>
            <input id="dept-prefix" className={`form-control ${bad("codePrefix")}`} value={codePrefix} onChange={(e) => setCodePrefix(e.target.value)} placeholder="เช่น MT" />
            <div className="invalid-feedback">{errors.codePrefix}</div>
          </div>
          <div className="col-12">
            <div className="form-check form-switch">
              <input id="dept-conf" className="form-check-input" type="checkbox" role="switch" checked={confidential} onChange={(e) => setConfidential(e.target.checked)} />
              <label className="form-check-label small" htmlFor="dept-conf">
                เอกสารลับ — ผู้ดูแลระบบไม่เห็นแม้รายการเอกสารของแผนกนี้
              </label>
            </div>
          </div>

          <div className="col-12">
            <div className="fw-semibold small mb-1">ตำแหน่งในแผนก</div>
            <div className="row g-2">
              <div className="col-md-6">
                <label className="form-label small text-secondary mb-1">ตำแหน่งหัวหน้า (บทบาทหัวหน้าแผนก)</label>
                <input id="dept-head-pos" className={`form-control ${bad("positions")}`} value={headPositionName} onChange={(e) => setHeadPositionName(e.target.value)} placeholder={`หัวหน้า${trimmed}`} />
              </div>
              <div className="col-md-6">
                <label className="form-label small text-secondary mb-1">ตำแหน่งพนักงาน</label>
                <input id="dept-staff-pos" className={`form-control ${bad("positions")}`} value={staffPositionName} onChange={(e) => setStaffPositionName(e.target.value)} placeholder={`พนักงาน${trimmed}`} />
              </div>
            </div>
            {errors.positions && <div className="text-danger small mt-1">{errors.positions}</div>}
          </div>

          <div className="col-12">
            <div className="fw-semibold small mb-1">คนที่จะเป็นหัวหน้า</div>
            <div className="d-flex flex-wrap gap-3 mb-2">
              {[
                ["none", "ยังไม่กำหนด (ผู้บริหารอนุมัติแทนไปก่อน)"],
                ["existing", "เลือกจากผู้ใช้ที่มีอยู่"],
                ["new", "สร้างบัญชีหัวหน้าใหม่"],
              ].map(([mode, label]) => (
                <div key={mode} className="form-check">
                  <input id={`dept-head-${mode}`} className="form-check-input" type="radio" checked={headMode === mode} onChange={() => setHeadMode(mode)} />
                  <label className="form-check-label small" htmlFor={`dept-head-${mode}`}>
                    {label}
                  </label>
                </div>
              ))}
            </div>
            {headMode === "existing" && (
              <select id="dept-head-user" className={`form-select ${bad("head")}`} value={headUserId} onChange={(e) => setHeadUserId(e.target.value)}>
                <option value="">— เลือกผู้ใช้ —</option>
                {candidates.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.department})
                  </option>
                ))}
              </select>
            )}
            {headMode === "new" && (
              <div className="row g-2">
                <div className="col-md-4">
                  <input id="dept-new-username" className={`form-control ${bad("head")}`} placeholder="ชื่อผู้ใช้" value={newHead.username} onChange={(e) => setNewHead({ ...newHead, username: e.target.value })} />
                </div>
                <div className="col-md-4">
                  <input id="dept-new-name" className={`form-control ${bad("head")}`} placeholder="ชื่อ-นามสกุล" value={newHead.name} onChange={(e) => setNewHead({ ...newHead, name: e.target.value })} />
                </div>
                <div className="col-md-4">
                  <input id="dept-new-pass" type="password" autoComplete="new-password" className={`form-control ${bad("head")}`} placeholder="รหัสผ่านชั่วคราว (≥ 8)" value={newHead.password} onChange={(e) => setNewHead({ ...newHead, password: e.target.value })} />
                </div>
              </div>
            )}
            {errors.head && <div className="text-danger small mt-1">{errors.head}</div>}
            {headMode !== "none" && <div className="form-text">บัญชีจะเป็นหัวหน้าเมื่อผู้บริหารอนุมัติ และต้องตั้งรหัสผ่านใหม่ตอนเข้าครั้งแรก</div>}
          </div>

          <div className="col-12">
            <div className="fw-semibold small mb-1">กำหนดสิทธิ์ให้แผนกอื่นเห็น/ใช้งานเอกสารของแผนกนี้ (ข้ามแผนก)</div>
            <div className="table-responsive border rounded-3">
              <table className="table table-sm mb-0">
                <thead>
                  <tr>
                    <th>ตำแหน่ง</th>
                    <th>แผนก</th>
                    <th style={{ width: 190 }}>สิทธิ์</th>
                  </tr>
                </thead>
                <tbody>
                  {otherPositions.map((p) => (
                    <tr key={p.id}>
                      <td className="small">{p.name}</td>
                      <td className="small text-secondary">{p.department}</td>
                      <td>
                        <select id={`dept-acc-${p.id}`} className="form-select form-select-sm" value={access[p.id] ?? "none"} onChange={(e) => setAccess({ ...access, [p.id]: e.target.value })}>
                          {CROSS_DEPT_LEVELS.map((l) => (
                            <option key={l} value={l}>
                              {ACCESS_LEVELS[l].label}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="form-text">ปรับเพิ่มภายหลังได้ที่เมนู "บทบาทและสิทธิ์" (ต้องให้หัวหน้าแผนกอนุมัติ)</div>
          </div>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 3.7 ระบบจัดการหมวดหมู่เอกสาร
// ---------------------------------------------------------------------------

function CategoriesPage({ ctx }) {
  const { db, commit, remote, notify, log } = ctx;
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const docCount = (id) => db.documents.filter((d) => d.categoryId === id).length;

  const confirmDelete = () => {
    const category = deleting;
    setDeleting(null);
    if (docCount(category.id) > 0) {
      notify("ไม่สามารถลบหมวดหมู่ที่ยังมีเอกสารอยู่ได้ กรุณาย้ายหรือลบเอกสารก่อน", "danger");
      return;
    }
    const entry = log("CATEGORY_DELETE", category.name);
    commit((d) => addLogs({ ...d, categories: d.categories.filter((c) => c.id !== category.id) }, entry));
    remote(() => api.categories.remove(category.id));
    notify(`ลบหมวดหมู่ ${category.name} สำเร็จ`);
  };

  return (
    <>
      <PageHeader
        icon="bi-tags"
        title="จัดการหมวดหมู่เอกสาร"
        subtitle="กำหนดหมวดหมู่และแผนกที่เป็นเจ้าของ เพื่อใช้ควบคุมสิทธิ์ตามโครงสร้างองค์กร"
        actions={
          <button type="button" className="btn btn-dark" onClick={() => setEditing({})}>
            <i className="bi bi-plus-lg me-1" />
            เพิ่มหมวดหมู่
          </button>
        }
      />
      <div className="card shadow-sm border-0">
        <div className="table-responsive">
          <table className="table table-hover mb-0">
            <thead>
              <tr>
                <th>หมวดหมู่</th>
                <th>รหัสนำหน้า</th>
                <th>แผนกเจ้าของ</th>
                <th>รายละเอียด</th>
                <th className="text-center">จำนวนเอกสาร</th>
                <th className="text-end">การกระทำ</th>
              </tr>
            </thead>
            <tbody>
              {db.categories.length === 0 && <EmptyRow colSpan={6} text="ยังไม่มีหมวดหมู่" />}
              {db.categories.map((c) => (
                <tr key={c.id}>
                  <td>
                    <span className="me-2 fs-5">{c.icon}</span>
                    <span className="fw-medium" style={{ color: c.color }}>
                      {c.name}
                    </span>
                  </td>
                  <td>
                    <code>DOC-{c.codePrefix}</code>
                  </td>
                  <td className="small">{c.department || <span className="text-secondary">ทุกแผนก (ใช้ร่วมกัน)</span>}</td>
                  <td className="small text-secondary">{c.description}</td>
                  <td className="text-center">{docCount(c.id)}</td>
                  <td className="text-end text-nowrap">
                    <button type="button" className="btn btn-sm btn-outline-primary btn-icon me-1" title="แก้ไข" onClick={() => setEditing(c)}>
                      <i className="bi bi-pencil" />
                    </button>
                    <button type="button" className="btn btn-sm btn-outline-danger btn-icon" title="ลบ" onClick={() => setDeleting(c)}>
                      <i className="bi bi-trash" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {editing && <CategoryFormModal ctx={ctx} category={editing.id ? editing : null} onClose={() => setEditing(null)} />}
      {deleting && (
        <ConfirmModal
          title="ยืนยันการลบหมวดหมู่"
          message={
            docCount(deleting.id) > 0 ? (
              <span className="text-danger">
                หมวดหมู่ <strong>{deleting.name}</strong> ยังมีเอกสาร {docCount(deleting.id)} รายการ จึงไม่สามารถลบได้
              </span>
            ) : (
              <>
                ต้องการลบหมวดหมู่ <strong>{deleting.name}</strong> ใช่หรือไม่?
              </>
            )
          }
          confirmLabel="ลบหมวดหมู่"
          onConfirm={confirmDelete}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  );
}

function CategoryFormModal({ ctx, category, onClose }) {
  const { db, commit, remote, notify, log } = ctx;
  const [values, setValues] = useState(
    category ?? { name: "", codePrefix: "", icon: "📁", color: "#3B82F6", department: "", description: "", userPermissions: {} },
  );
  const [errors, setErrors] = useState({});
  const set = (key, value) => setValues((v) => ({ ...v, [key]: value }));

  const submit = (e) => {
    e.preventDefault();
    const v = { ...values, name: values.name.trim(), codePrefix: values.codePrefix.trim().toUpperCase() };
    const errs = {};
    if (!v.name) errs.name = "กรุณากรอกชื่อหมวดหมู่";
    else if (db.categories.some((c) => c.name === v.name && c.id !== category?.id)) errs.name = "ชื่อหมวดหมู่นี้มีอยู่แล้ว";
    if (!/^[A-Z0-9]{2,6}$/.test(v.codePrefix)) errs.codePrefix = "ใช้ตัวอักษรภาษาอังกฤษ/ตัวเลข 2-6 ตัว";
    else if (db.categories.some((c) => c.codePrefix === v.codePrefix && c.id !== category?.id)) errs.codePrefix = "รหัสนำหน้านี้ถูกใช้แล้ว";
    // แผนกเจ้าของหมวดหมู่ = แผนกที่หัวหน้าเป็นผู้อนุมัติ จึงห้ามย้ายหมวดหมู่ที่มีเอกสารอยู่แล้วไปแผนกอื่น
    if (category && category.department !== v.department && db.documents.some((d) => d.categoryId === category.id)) {
      errs.department = "หมวดหมู่นี้มีเอกสารแล้ว เปลี่ยนแผนกเจ้าของไม่ได้ (ผู้อนุมัติจะเปลี่ยนไป) — ให้สร้างหมวดหมู่ใหม่แทน";
    }
    setErrors(errs);
    if (Object.keys(errs).length) return;

    if (category) {
      const entry = log("CATEGORY_UPDATE", v.name);
      commit((d) => addLogs({ ...d, categories: d.categories.map((c) => (c.id === category.id ? { ...c, ...v } : c)) }, entry));
      remote(() => api.categories.update({ ...category, ...v }));
    } else {
      const created = { ...v, id: uid() };
      const entry = log("CATEGORY_CREATE", v.name, v.department || "ทุกแผนก");
      commit((d) => addLogs({ ...d, categories: [...d.categories, created] }, entry));
      remote(() => api.categories.create(created));
    }
    notify("บันทึกหมวดหมู่สำเร็จ");
    onClose();
  };

  return (
    <Modal
      title={category ? "แก้ไขหมวดหมู่" : "เพิ่มหมวดหมู่"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-light" onClick={onClose}>
            ยกเลิก
          </button>
          <button type="submit" form="category-form" className="btn btn-dark">
            บันทึก
          </button>
        </>
      }
    >
      <form id="category-form" onSubmit={submit} noValidate>
        <div className="row g-3">
          <div className="col-12">
            <label className="form-label small">ชื่อหมวดหมู่ *</label>
            <input className={`form-control ${errors.name ? "is-invalid" : ""}`} value={values.name} onChange={(e) => set("name", e.target.value)} />
            <div className="invalid-feedback">{errors.name}</div>
          </div>
          <div className="col-6">
            <label className="form-label small">รหัสนำหน้าเอกสาร *</label>
            <input
              className={`form-control ${errors.codePrefix ? "is-invalid" : ""}`}
              value={values.codePrefix}
              onChange={(e) => set("codePrefix", e.target.value)}
              placeholder="เช่น QC"
            />
            <div className="invalid-feedback">{errors.codePrefix}</div>
          </div>
          <div className="col-3">
            <label className="form-label small">ไอคอน</label>
            <input className="form-control text-center" value={values.icon} maxLength={4} onChange={(e) => set("icon", e.target.value)} />
          </div>
          <div className="col-3">
            <label className="form-label small">สี</label>
            <input type="color" className="form-control form-control-color w-100" value={values.color} onChange={(e) => set("color", e.target.value)} />
          </div>
          <div className="col-12">
            <label className="form-label small">แผนกเจ้าของ (ใช้กำหนดสิทธิ์ตามโครงสร้างองค์กร)</label>
            <select className={`form-select ${errors.department ? "is-invalid" : ""}`} value={values.department} onChange={(e) => set("department", e.target.value)}>
              <option value="">ทุกแผนก (ใช้ร่วมกัน)</option>
              {db.departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <div className="invalid-feedback">{errors.department}</div>
          </div>
          <div className="col-12">
            <label className="form-label small">รายละเอียด</label>
            <textarea className="form-control" rows={2} value={values.description} onChange={(e) => set("description", e.target.value)} />
          </div>
          <div className="col-12">
            <div className="form-check form-switch">
              <input id="cat-confidential" className="form-check-input" type="checkbox" role="switch" checked={!!values.confidential} onChange={(e) => set("confidential", e.target.checked)} />
              <label className="form-check-label small" htmlFor="cat-confidential">
                <i className="bi bi-shield-lock me-1" />
                เอกสารลับ (การเงิน เงินเดือน สูตรผลิต) — ผู้ดูแลระบบไม่เห็นแม้รายการเอกสารในหมวดหมู่นี้
              </label>
            </div>
          </div>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 3.2 ระบบจัดการข้อมูลผู้ใช้งาน
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// กฎการจัดการผู้ใช้: ผู้ดูแลระบบเพิ่มพนักงานได้เอง แต่การแต่งตั้งหัวหน้า/ผู้ดูแลระบบต้องให้ผู้บริหารอนุมัติ
// ---------------------------------------------------------------------------

const PRIVILEGED_ROLES = ["executive", "manager", "admin"];
const MAX_MANAGERS_PER_DEPARTMENT = 2; // หัวหน้า 1 + รองหัวหน้า 1

// บทบาท/แผนกที่ได้จริงเมื่ออยู่ตำแหน่งนั้น (ไม่มีตำแหน่ง = ใช้บทบาท/แผนกที่ระบุเอง)
function resolveAssignment(db, a) {
  const p = db.positions.find((x) => x.id === a.positionId);
  return p ? { positionId: p.id, roleId: p.roleId, department: p.department } : { positionId: "", roleId: a.roleId, department: a.department };
}

// การเปลี่ยนบทบาทที่ต้องให้ผู้บริหารอนุมัติ: แต่งตั้งเป็นหัวหน้า/ผู้บริหาร/ผู้ดูแลระบบ, ย้ายไปเป็นหัวหน้าแผนกอื่น
// และลดตำแหน่ง/ถอดคนที่เป็นหัวหน้า/ผู้บริหาร/ผู้ดูแลระบบอยู่แล้ว (กันผู้ดูแลระบบถอดผู้อนุมัติทิ้งเอง)
const isPromotion = (before, after) =>
  (PRIVILEGED_ROLES.includes(after.roleId) || PRIVILEGED_ROLES.includes(before?.roleId)) &&
  (!before || before.roleId !== after.roleId || before.department !== after.department);

// ผู้บริหารเป็นผู้อนุมัติการแต่งตั้ง (ห้ามอนุมัติคำขอของตนเอง)
const canApproveRoleRequest = (db, approver, target) => !!approver?.active && roleHas(db, approver, "users.approve") && approver.id !== target.id;
const hasRoleApprover = (db) => db.users.some((u) => u.active && roleHas(db, u, "users.approve"));
const otherRoleApprovers = (db, userId) => db.users.filter((u) => u.id !== userId && u.active && roleHas(db, u, "users.approve")).length;
const LAST_APPROVER_ERROR = "ต้องมีผู้บริหารที่เปิดใช้งานอย่างน้อย 1 คน (ผู้อนุมัติการแต่งตั้ง)";

// นับหัวหน้าในแผนก รวมคำขอแต่งตั้งที่ยังรออนุมัติ (ไม่นับผู้ใช้ excludeId)
function managerCount(db, department, excludeId) {
  return db.users.filter((u) => {
    if (u.id === excludeId) return false;
    const current = u.active && u.roleId === "manager" && u.department === department;
    const requested = u.pendingRole?.roleId === "manager" && u.pendingRole.department === department;
    return current || requested;
  }).length;
}

function managerLimitError(db, userId, after) {
  if (after.roleId !== "manager" || managerCount(db, after.department, userId) < MAX_MANAGERS_PER_DEPARTMENT) return null;
  return `${after.department} มีหัวหน้าครบ ${MAX_MANAGERS_PER_DEPARTMENT} คนแล้ว (หัวหน้า 1 + รองหัวหน้า 1 รวมที่รออนุมัติ)`;
}

// บัญชีที่เคยใช้งานแล้วห้ามลบ เพื่อให้ประวัติว่าใครอัปโหลด/อนุมัติอะไรยังครบ — ให้ปิดบัญชีแทน
function userHasHistory(db, u) {
  if (u.lastLoginAt) return true;
  if (db.activityLogs.some((l) => l.userId === u.id)) return true;
  return db.documents.some(
    (d) => d.ownerId === u.id || d.createdBy === u.id || d.versions.some((v) => v.uploadedBy === u.id || v.reviewedBy === u.id),
  );
}

const assignmentLabel = (db, a) =>
  `${db.positions.find((p) => p.id === a.positionId)?.name ?? db.roles.find((r) => r.id === a.roleId)?.name ?? a.roleId} · ${a.department}`;

function otherActiveAdmins(db, userId) {
  return db.users.filter((u) => u.roleId === "admin" && u.active && u.id !== userId).length;
}

function UsersPage({ ctx }) {
  const { db, user, commit, remote, notify, log } = ctx;
  const [keyword, setKeyword] = useState("");
  // มาจากปุ่ม "เพิ่มผู้ใช้" ในหน้าแผนก: เปิดฟอร์มเพิ่มผู้ใช้ที่เลือกแผนกนั้นไว้ให้
  const newDept = ctx.route.params.newDept;
  const [editing, setEditing] = useState(() => (newDept ? {} : null));
  const [deleting, setDeleting] = useState(null);
  const [importing, setImporting] = useState(false);

  const roleName = (id) => db.roles.find((r) => r.id === id)?.name ?? id;
  const positionName = (id) => db.positions.find((p) => p.id === id)?.name ?? "-";

  const k = keyword.trim().toLowerCase();
  const users = db.users.filter(
    (u) => !k || [u.username, u.name, u.department, roleName(u.roleId), positionName(u.positionId)].some((v) => v.toLowerCase().includes(k)),
  );

  const toggleActive = (target) => {
    if (target.id === user.id) return notify("ไม่สามารถปิดบัญชีของตนเองได้", "danger");
    if (target.active && target.roleId === "admin" && otherActiveAdmins(db, target.id) === 0) {
      return notify("ต้องมีผู้ดูแลระบบที่เปิดใช้งานอย่างน้อย 1 บัญชี", "danger");
    }
    if (target.active && roleHas(db, target, "users.approve") && otherRoleApprovers(db, target.id) === 0) return notify(LAST_APPROVER_ERROR, "danger");
    // เปิดบัญชีหัวหน้าที่เคยปิดไว้ ต้องไม่ทำให้หัวหน้าในแผนกเกินกำหนด
    if (!target.active) {
      const limit = managerLimitError(db, target.id, target);
      if (limit) return notify(`เปิดใช้งานไม่ได้: ${limit}`, "danger");
    }
    const entry = log("USER_STATUS", target.username, target.active ? "ปิดการใช้งาน" : "เปิดการใช้งาน");
    commit((d) => addLogs({ ...d, users: d.users.map((u) => (u.id === target.id ? { ...u, active: !u.active } : u)) }, entry));
    remote(() => api.users.update(userPayload({ ...target, active: !target.active })));
    notify(`${target.active ? "ปิด" : "เปิด"}การใช้งานบัญชี ${target.username} แล้ว`);
  };

  const cancelRequest = (target) => {
    const next = { ...target, pendingRole: null };
    const entry = log("ROLE_REJECT", target.username, "ผู้ดูแลระบบยกเลิกคำขอแต่งตั้ง");
    commit((d) => addLogs({ ...d, users: d.users.map((u) => (u.id === target.id ? next : u)) }, entry));
    remote(() => api.users.update(userPayload(next)));
    notify(`ยกเลิกคำขอแต่งตั้งของ ${target.username} แล้ว`, "secondary");
  };

  const confirmDelete = () => {
    const target = deleting;
    setDeleting(null);
    if (target.id === user.id) return notify("ไม่สามารถลบบัญชีของตนเองได้", "danger");
    if (userHasHistory(db, target)) return notify("บัญชีนี้เคยใช้งานแล้ว ลบไม่ได้ — ให้ปิดใช้งานแทน เพื่อเก็บประวัติไว้", "danger");
    if (roleHas(db, target, "users.approve") && otherRoleApprovers(db, target.id) === 0) return notify(LAST_APPROVER_ERROR, "danger");
    if (target.roleId === "admin" && otherActiveAdmins(db, target.id) === 0) {
      return notify("ต้องมีผู้ดูแลระบบที่เปิดใช้งานอย่างน้อย 1 บัญชี", "danger");
    }
    const entry = log("USER_DELETE", target.username, target.name);
    commit((d) =>
      addLogs(
        {
          ...d,
          users: d.users.filter((u) => u.id !== target.id),
          categories: d.categories.map((c) => {
            const userPermissions = { ...c.userPermissions };
            delete userPermissions[target.id];
            return { ...c, userPermissions };
          }),
        },
        entry,
      ),
    );
    remote(() => api.users.remove(target.id));
    notify(`ลบผู้ใช้งาน ${target.username} สำเร็จ`);
  };

  return (
    <>
      <PageHeader
        icon="bi-people"
        title="จัดการข้อมูลผู้ใช้งาน"
        subtitle={`เพิ่มพนักงานได้ทันที · แต่งตั้งหัวหน้า/ผู้บริหาร/ผู้ดูแลระบบต้องให้ผู้บริหารอนุมัติ · หัวหน้าไม่เกิน ${MAX_MANAGERS_PER_DEPARTMENT} คนต่อแผนก`}
        actions={
          <>
            <button type="button" className="btn btn-outline-dark" onClick={() => setImporting(true)}>
              <i className="bi bi-file-earmark-arrow-up me-1" />
              นำเข้าผู้ใช้ (CSV)
            </button>
            <button type="button" className="btn btn-dark" onClick={() => setEditing({})}>
              <i className="bi bi-person-plus me-1" />
              เพิ่มผู้ใช้งาน
            </button>
          </>
        }
      />
      <div className="card shadow-sm border-0">
        <div className="card-body pb-0">
          <input className="form-control" style={{ maxWidth: 360 }} placeholder="ค้นหาชื่อ ชื่อผู้ใช้ แผนก หรือบทบาท" value={keyword} onChange={(e) => setKeyword(e.target.value)} />
        </div>
        <div className="table-responsive">
          <table className="table table-hover mb-0 mt-2">
            <thead>
              <tr>
                <th>ชื่อผู้ใช้</th>
                <th>ชื่อ-นามสกุล</th>
                <th>ตำแหน่ง</th>
                <th>บทบาท</th>
                <th>แผนก</th>
                <th>เข้าสู่ระบบล่าสุด</th>
                <th>สถานะ</th>
                <th className="text-end">การกระทำ</th>
              </tr>
            </thead>
            <tbody>
              {users.length === 0 && <EmptyRow colSpan={8} text="ไม่พบผู้ใช้งาน" />}
              {users.map((u) => (
                <tr key={u.id} className={u.active ? "" : "text-secondary"}>
                  <td>
                    <code>{u.username}</code>
                    {u.id === user.id && <span className="badge text-bg-info ms-1">คุณ</span>}
                  </td>
                  <td>{u.name}</td>
                  <td className="small">
                    {positionName(u.positionId)}
                    {u.pendingRole && (
                      <div>
                        <span className="badge text-bg-warning fw-normal" title={`ขอโดย ${db.users.find((x) => x.id === u.pendingRole.by)?.name ?? "-"} · ${formatDateTime(u.pendingRole.at)}`}>
                          <i className="bi bi-hourglass-split me-1" />
                          รอผู้บริหารอนุมัติ: {assignmentLabel(db, u.pendingRole)}
                        </span>
                      </div>
                    )}
                  </td>
                  <td className="small">{roleName(u.roleId)}</td>
                  <td className="small">{u.department}</td>
                  <td className="small text-nowrap">{formatDateTime(u.lastLoginAt)}</td>
                  <td>
                    <div className="form-check form-switch mb-0">
                      <input
                        className="form-check-input"
                        type="checkbox"
                        role="switch"
                        checked={u.active}
                        disabled={u.id === user.id}
                        onChange={() => toggleActive(u)}
                        aria-label="เปิด/ปิดบัญชี"
                      />
                      <span className={`small ${u.active ? "text-success" : "text-secondary"}`}>{u.active ? "เปิดใช้งาน" : "ปิดใช้งาน"}</span>
                    </div>
                  </td>
                  <td className="text-end text-nowrap">
                    <button type="button" className="btn btn-sm btn-outline-primary btn-icon me-1" title="แก้ไข" onClick={() => setEditing(u)}>
                      <i className="bi bi-pencil" />
                    </button>
                    {u.pendingRole && (
                      <button type="button" className="btn btn-sm btn-outline-secondary btn-icon me-1" title="ยกเลิกคำขอแต่งตั้ง" onClick={() => cancelRequest(u)}>
                        <i className="bi bi-x-circle" />
                      </button>
                    )}
                    {/* บัญชีที่เคยใช้งานแล้วลบไม่ได้ ให้ปิดใช้งานแทน */}
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-danger btn-icon"
                      title={userHasHistory(db, u) ? "บัญชีนี้เคยใช้งานแล้ว ลบไม่ได้ — ใช้ปิดใช้งานแทน" : "ลบ (บัญชีที่ยังไม่เคยใช้งาน)"}
                      disabled={u.id === user.id || userHasHistory(db, u)}
                      onClick={() => setDeleting(u)}
                    >
                      <i className="bi bi-trash" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {editing && (
        <UserFormModal
          ctx={ctx}
          target={editing.id ? editing : null}
          defaultDept={editing.id ? undefined : newDept}
          onClose={() => {
            setEditing(null);
            if (newDept) navigate("users");
          }}
        />
      )}
      {importing && <ImportUsersModal ctx={ctx} onClose={() => setImporting(false)} />}
      {deleting && (
        <ConfirmModal
          title="ยืนยันการลบผู้ใช้งาน"
          message={
            <>
              ต้องการลบผู้ใช้งาน <strong>{deleting.name}</strong> (<code>{deleting.username}</code>) ใช่หรือไม่?
              <div className="small text-secondary mt-2">ลบได้เฉพาะบัญชีที่ยังไม่เคยใช้งาน · บัญชีที่เคยใช้งานแล้วให้ "ปิดใช้งาน" แทน</div>
            </>
          }
          confirmLabel="ลบผู้ใช้งาน"
          onConfirm={confirmDelete}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  );
}

function UserFormModal({ ctx, target, onClose, defaultDept }) {
  const { db, user, commit, remote, notify, log } = ctx;
  const [values, setValues] = useState(() => {
    if (target) return { username: target.username, name: target.name, positionId: target.positionId ?? "", roleId: target.roleId, department: target.department, active: target.active };
    // เพิ่มผู้ใช้จากหน้าแผนก: เลือกตำแหน่งพนักงานของแผนกนั้นไว้ให้ก่อน
    const deptStaff = defaultDept ? db.positions.find((p) => p.department === defaultDept && p.roleId === "operator") : null;
    return {
      username: "",
      name: "",
      positionId: deptStaff?.id ?? db.positions.find((p) => p.roleId === "operator")?.id ?? "",
      roleId: "operator",
      department: defaultDept && db.departments.includes(defaultDept) ? defaultDept : db.departments[0],
      active: true,
    };
  });
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const set = (key, value) => setValues((v) => ({ ...v, [key]: value }));
  const isSelf = target?.id === user.id;
  const position = db.positions.find((p) => p.id === values.positionId);
  const positionName = (id) => db.positions.find((p) => p.id === id)?.name ?? "ไม่ระบุตำแหน่ง";
  const after = resolveAssignment(db, values);
  const promote = isPromotion(target ? resolveAssignment(db, { ...target, positionId: target.positionId ?? "" }) : null, after);
  // รีเซ็ตรหัสผ่านบัญชีระดับหัวหน้าขึ้นไปไม่ได้ (กันผู้ดูแลระบบเข้าบัญชีผู้อนุมัติ) — เจ้าของบัญชีเปลี่ยนเองที่เมนูผู้ใช้
  const passwordLocked = !!target && !isSelf && PRIVILEGED_ROLES.includes(target.roleId);

  const submit = async (e) => {
    e.preventDefault();
    const v = { ...values, username: values.username.trim(), name: values.name.trim() };
    if (position) {
      v.roleId = position.roleId;
      v.department = position.department;
    }
    const errs = {};
    if (!/^[a-zA-Z0-9._-]{3,30}$/.test(v.username)) errs.username = "ใช้ a-z, 0-9, . _ - ความยาว 3-30 ตัวอักษร";
    else if (db.users.some((u) => u.username.toLowerCase() === v.username.toLowerCase() && u.id !== target?.id)) errs.username = "ชื่อผู้ใช้นี้ถูกใช้แล้ว";
    if (!v.name) errs.name = "กรุณากรอกชื่อ-นามสกุล";
    if (!target || password) {
      if (password.length < 8) errs.password = "รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร";
      else if (password !== confirm) errs.confirm = "ยืนยันรหัสผ่านไม่ตรงกัน";
    }
    if (target && target.active && roleHas(db, target, "users.approve") && !(v.active && roleHas(db, v, "users.approve")) && otherRoleApprovers(db, target.id) === 0) {
      errs.positionId = LAST_APPROVER_ERROR;
    }
    if (target && !target.active && v.active && !promote && !errs.positionId) {
      const limit = managerLimitError(db, target.id, v);
      if (limit) errs.positionId = limit;
    }
    if (password && passwordLocked) errs.password = "รีเซ็ตรหัสผ่านบัญชีหัวหน้า/ผู้บริหาร/ผู้ดูแลระบบไม่ได้";
    else if (password && target && promote) errs.password = "ห้ามเปลี่ยนรหัสผ่านพร้อมกับการแต่งตั้ง";
    const losingAdmin = target?.roleId === "admin" && (v.roleId !== "admin" || !v.active);
    if (losingAdmin && otherActiveAdmins(db, target.id) === 0) errs.positionId = "ต้องมีผู้ดูแลระบบที่เปิดใช้งานอย่างน้อย 1 บัญชี";
    if (isSelf && (v.positionId !== (target.positionId ?? "") || v.roleId !== target.roleId || v.department !== target.department)) {
      errs.positionId = "ไม่สามารถเปลี่ยนตำแหน่ง/บทบาทของตนเองได้";
    }
    if (promote && !errs.positionId) errs.positionId = managerLimitError(db, target?.id, after) ?? (hasRoleApprover(db) ? undefined : "ยังไม่มีผู้บริหารที่อนุมัติการแต่งตั้งได้");
    if (!errs.positionId) delete errs.positionId;
    setErrors(errs);
    if (Object.keys(errs).length) return;

    // แต่งตั้งเป็นหัวหน้า/ผู้บริหาร/ผู้ดูแลระบบ: บันทึกเป็นคำขอ บัญชียังคงสิทธิ์เดิม (บัญชีใหม่ปิดไว้ก่อน) จนกว่าผู้บริหารจะอนุมัติ
    if (promote) {
      const pendingRole = { ...after, by: user.id, at: nowISO(), activate: !target };
      Object.assign(v, target ? { positionId: target.positionId ?? "", roleId: target.roleId, department: target.department } : { positionId: "", roleId: "operator", department: after.department, active: false });
      v.pendingRole = pendingRole;
    }

    const bcrypt = getBcrypt();
    if (password && !bcrypt) return notify("ไม่สามารถโหลดโมดูลเข้ารหัสได้", "danger");
    setSaving(true);
    const passwordHash = password ? await bcrypt.hash(password, 10) : target.passwordHash;
    // รหัสผ่านที่ผู้ดูแลระบบตั้งให้เป็นรหัสชั่วคราว เจ้าของบัญชีต้องเปลี่ยนเองตอนเข้าระบบครั้งแรก
    if (password && !isSelf) v.mustChangePassword = true;

    const requestLog = promote ? log("ROLE_REQUEST", v.username, `ขอเปลี่ยนบทบาทเป็น ${assignmentLabel(db, after)} — รอผู้บริหารอนุมัติ`) : null;
    if (target) {
      const entries = [
        log("USER_UPDATE", v.username, password ? "แก้ไขข้อมูลและรีเซ็ตรหัสผ่าน" : "แก้ไขข้อมูล"),
        (target.positionId ?? "") !== v.positionId
          ? log("USER_POSITION", v.username, `${positionName(target.positionId)} → ${positionName(v.positionId)}`)
          : null,
        requestLog,
      ];
      commit((d) => addLogs({ ...d, users: d.users.map((u) => (u.id === target.id ? { ...u, ...v, passwordHash } : u)) }, entries));
      remote(() => api.users.update(userPayload({ ...target, ...v }), password));
    } else {
      const newUser = { id: uid(), ...v, passwordHash, createdAt: nowISO(), lastLoginAt: null };
      const entry = log("USER_CREATE", v.username, `${v.name} · ${positionName(v.positionId)} · ${v.department}`);
      commit((d) => addLogs({ ...d, users: [...d.users, newUser] }, [entry, requestLog]));
      remote(() => api.users.create(userPayload(newUser), password));
    }
    notify(promote ? "บันทึกแล้ว — การเปลี่ยนบทบาทจะมีผลเมื่อผู้บริหารอนุมัติ" : "บันทึกข้อมูลผู้ใช้งานสำเร็จ", promote ? "info" : "success");
    onClose();
  };

  const invalid = (key) => (errors[key] ? "is-invalid" : "");

  return (
    <Modal
      title={target ? `แก้ไขผู้ใช้งาน ${target.username}` : "เพิ่มผู้ใช้งาน"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-light" onClick={onClose}>
            ยกเลิก
          </button>
          <button type="submit" form="user-form" className="btn btn-dark" disabled={saving}>
            {saving && <span className="spinner-border spinner-border-sm me-2" />}
            บันทึก
          </button>
        </>
      }
    >
      <form id="user-form" onSubmit={submit} noValidate autoComplete="off">
        <div className="row g-3">
          <div className="col-md-6">
            <label className="form-label small">ชื่อผู้ใช้ (Username) *</label>
            <input className={`form-control ${invalid("username")}`} value={values.username} onChange={(e) => set("username", e.target.value)} />
            <div className="invalid-feedback">{errors.username}</div>
          </div>
          <div className="col-md-6">
            <label className="form-label small">ชื่อ-นามสกุล *</label>
            <input className={`form-control ${invalid("name")}`} value={values.name} onChange={(e) => set("name", e.target.value)} />
            <div className="invalid-feedback">{errors.name}</div>
          </div>
          <div className="col-12">
            <label className="form-label small">ตำแหน่ง (สิทธิ์จะเปลี่ยนตามตำแหน่ง) *</label>
            <select className={`form-select ${invalid("positionId")}`} value={values.positionId} disabled={isSelf} onChange={(e) => set("positionId", e.target.value)}>
              <option value="">— ไม่ระบุตำแหน่ง (กำหนดบทบาทและแผนกเอง) —</option>
              {db.positions.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {p.department}
                </option>
              ))}
            </select>
            <div className="invalid-feedback">{errors.positionId}</div>
            {isSelf && <div className="form-text">เปลี่ยนตำแหน่ง/บทบาทของตนเองไม่ได้</div>}
            {promote && !errors.positionId && (
              <div className="alert alert-info small py-2 mt-2 mb-0">
                <i className="bi bi-person-check me-1" />
                การเปลี่ยนบทบาทเป็น <strong>{assignmentLabel(db, after)}</strong> ต้องให้ผู้บริหารอนุมัติก่อน
                {target ? " — ระหว่างนี้บัญชียังใช้สิทธิ์เดิม" : " — บัญชีจะเปิดใช้งานเมื่ออนุมัติ"}
              </div>
            )}
          </div>
          <div className="col-md-6">
            <label className="form-label small">บทบาท (Role)</label>
            <select
              className={`form-select ${invalid("roleId")}`}
              value={position ? position.roleId : values.roleId}
              disabled={isSelf || !!position}
              onChange={(e) => set("roleId", e.target.value)}
            >
              {db.roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
            <div className="invalid-feedback">{errors.roleId}</div>
          </div>
          <div className="col-md-6">
            <label className="form-label small">แผนก</label>
            <select
              className="form-select"
              value={position ? position.department : values.department}
              disabled={isSelf || !!position}
              onChange={(e) => set("department", e.target.value)}
            >
              {db.departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>
          <div className="col-md-6">
            <label className="form-label small">{target ? "รหัสผ่านชั่วคราวใหม่ (เว้นว่างหากไม่เปลี่ยน)" : "รหัสผ่านชั่วคราว *"}</label>
            <input type="password" autoComplete="new-password" disabled={passwordLocked} className={`form-control ${invalid("password")}`} value={password} onChange={(e) => setPassword(e.target.value)} />
            <div className="invalid-feedback">{errors.password}</div>
          </div>
          <div className="col-md-6">
            <label className="form-label small">ยืนยันรหัสผ่าน</label>
            <input type="password" autoComplete="new-password" disabled={passwordLocked} className={`form-control ${invalid("confirm")}`} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            <div className="invalid-feedback">{errors.confirm}</div>
          </div>
          <div className="col-12 form-text mt-0">
            {passwordLocked
              ? "บัญชีระดับหัวหน้าขึ้นไป ผู้ดูแลระบบรีเซ็ตรหัสผ่านไม่ได้ — เจ้าของบัญชีเปลี่ยนเอง หรือให้เจ้าของโปรเจกต์รีเซ็ตที่ฐานข้อมูล"
              : "อย่างน้อย 8 ตัวอักษร · ผู้ใช้ต้องตั้งรหัสผ่านใหม่เองตอนเข้าระบบครั้งแรก"}
          </div>
          <div className="col-12">
            <div className="form-check form-switch">
              <input
                id="user-active"
                className="form-check-input"
                type="checkbox"
                role="switch"
                checked={values.active}
                disabled={isSelf}
                onChange={(e) => set("active", e.target.checked)}
              />
              <label className="form-check-label small" htmlFor="user-active">
                เปิดใช้งานบัญชี
              </label>
            </div>
          </div>
        </div>
      </form>
    </Modal>
  );
}

// นำเข้าบัญชีผู้ใช้หลายคนจากไฟล์ CSV (Excel: บันทึกเป็น "CSV UTF-8")
const USER_IMPORT_COLUMNS = ["username", "name", "password", "position", "role", "department", "active"];
const TRUE_VALUES = ["", "1", "true", "yes", "y", "ใช่", "เปิด", "เปิดใช้งาน", "active"];

function validateUserRows(db, rows) {
  const [header, ...body] = rows;
  const cols = header.map((h) => h.trim().toLowerCase());
  const missing = ["username", "name", "password"].filter((c) => !cols.includes(c));
  if (missing.length) return { error: `ไม่พบคอลัมน์ที่จำเป็น: ${missing.join(", ")}` };
  const seen = new Set();
  const items = body.map((r, i) => {
    const get = (c) => (cols.includes(c) ? (r[cols.indexOf(c)] ?? "").trim() : "");
    const errors = [];
    const username = get("username");
    const positionText = get("position");
    const position = positionText ? db.positions.find((p) => p.name === positionText || p.id === positionText) : null;
    const roleText = get("role").toLowerCase();
    const role = db.roles.find((x) => x.id === roleText || x.name.toLowerCase() === roleText);
    const department = get("department");

    if (!/^[a-zA-Z0-9._-]{3,30}$/.test(username)) errors.push("username ไม่ถูกต้อง");
    else if (db.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) errors.push("username มีในระบบแล้ว");
    else if (seen.has(username.toLowerCase())) errors.push("username ซ้ำในไฟล์");
    seen.add(username.toLowerCase());
    if (!get("name")) errors.push("ไม่มีชื่อ-นามสกุล");
    if (get("password").length < 8) errors.push("รหัสผ่านสั้นกว่า 8 ตัวอักษร");
    if (positionText && !position) errors.push(`ไม่พบตำแหน่ง "${positionText}"`);
    if (PRIVILEGED_ROLES.includes(position?.roleId ?? role?.id)) errors.push("นำเข้าได้เฉพาะพนักงาน — แต่งตั้งหัวหน้า/ผู้บริหาร/ผู้ดูแลระบบให้เพิ่มทีละคนแล้วรอผู้บริหารอนุมัติ");
    if (!position) {
      if (!role) errors.push("ต้องระบุ position หรือ role ที่ถูกต้อง");
      if (!db.departments.includes(department)) errors.push("ต้องระบุ department ที่มีในระบบ");
    }
    return {
      line: i + 2,
      errors,
      user: {
        username,
        name: get("name"),
        password: get("password"),
        positionId: position?.id ?? "",
        roleId: position?.roleId ?? role?.id ?? "operator",
        department: position?.department ?? department,
        active: TRUE_VALUES.includes(get("active").toLowerCase()),
        mustChangePassword: true,
      },
    };
  });
  return { items };
}

function ImportUsersModal({ ctx, onClose }) {
  const { db, commit, remote, notify, log } = ctx;
  const [fileName, setFileName] = useState("");
  const [result, setResult] = useState(null);
  const [progress, setProgress] = useState(null);
  const valid = result?.items?.filter((i) => !i.errors.length) ?? [];

  const downloadTemplate = () => {
    const pos = (role) => db.positions.find((p) => p.roleId === role)?.name ?? "";
    saveCsv("user-import-template.csv", [
      USER_IMPORT_COLUMNS,
      ["somchai.k", "สมชาย ขยันงาน", "changeme1", pos("operator"), "", "", "1"],
      ["suda.r", "สุดา รักดี", "changeme2", pos("operator"), "", "", "1"],
      ["wichai.p", "วิชัย ไม่มีตำแหน่ง", "changeme3", "", "operator", db.departments[0], "1"],
    ]);
  };

  const pickFile = async (file) => {
    if (!file) return;
    setFileName(file.name);
    try {
      const rows = parseCsv(await file.text());
      setResult(rows.length < 2 ? { error: "ไฟล์ไม่มีข้อมูลผู้ใช้" } : validateUserRows(db, rows));
    } catch {
      setResult({ error: "อ่านไฟล์ไม่สำเร็จ" });
    }
  };

  const submit = async () => {
    const bcrypt = getBcrypt();
    if (!bcrypt) return notify("ไม่สามารถโหลดโมดูลเข้ารหัสได้", "danger");
    const at = nowISO();
    const users = [];
    for (const [i, item] of valid.entries()) {
      setProgress(i);
      const { password, ...rest } = item.user;
      users.push({ id: uid(), ...rest, passwordHash: await bcrypt.hash(password, 10), createdAt: at, lastLoginAt: null });
    }
    const entries = [
      log("USER_IMPORT", fileName, `${users.length} บัญชี: ${users.map((u) => u.username).join(", ")}`),
      ...users.map((u) => log("USER_CREATE", u.username, `${u.name} · นำเข้าจากไฟล์`)),
    ];
    commit((d) => addLogs({ ...d, users: [...d.users, ...users] }, entries));
    remote(() => api.users.import(users.map((u, i) => ({ ...userPayload(u), password: valid[i].user.password }))));
    notify(`นำเข้าผู้ใช้งาน ${users.length} บัญชีสำเร็จ`);
    onClose();
  };

  return (
    <Modal
      size="xl"
      title="นำเข้าบัญชีผู้ใช้งานจากไฟล์ (CSV)"
      onClose={onClose}
      footer={
        <>
          <span className="me-auto small text-secondary">
            {result?.items && `พร้อมนำเข้า ${valid.length} / ${result.items.length} บัญชี`}
            {progress !== null && ` · กำลังเข้ารหัสรหัสผ่าน ${progress + 1}/${valid.length}`}
          </span>
          <button type="button" className="btn btn-light" onClick={onClose}>
            ยกเลิก
          </button>
          <button type="button" className="btn btn-dark" disabled={!valid.length || progress !== null} onClick={submit}>
            {progress !== null && <span className="spinner-border spinner-border-sm me-2" />}
            นำเข้า {valid.length} บัญชี
          </button>
        </>
      }
    >
      <ol className="small mb-3">
        <li>
          ดาวน์โหลดแม่แบบ แล้วกรอกข้อมูลใน Excel (คอลัมน์ <code>{USER_IMPORT_COLUMNS.join(", ")}</code>)
        </li>
        <li>
          ระบุ <code>position</code> เป็นชื่อตำแหน่งในระบบ (บทบาทและแผนกจะได้ตามตำแหน่ง) หรือเว้นว่างแล้วระบุ <code>role</code> (admin / manager / operator) และ{" "}
          <code>department</code> แทน
        </li>
        <li>บันทึกไฟล์เป็น &quot;CSV UTF-8&quot; แล้วเลือกไฟล์ด้านล่าง ระบบจะตรวจสอบก่อนนำเข้า</li>
      </ol>
      <div className="d-flex flex-wrap gap-2 mb-3">
        <button type="button" className="btn btn-outline-success" onClick={downloadTemplate}>
          <i className="bi bi-download me-1" />
          ดาวน์โหลดแม่แบบ (.csv)
        </button>
        <label className="btn btn-outline-dark mb-0">
          <i className="bi bi-upload me-1" />
          เลือกไฟล์ CSV
          <input
            type="file"
            accept=".csv,text/csv"
            className="d-none"
            onChange={(e) => {
              pickFile(e.target.files[0]);
              e.target.value = "";
            }}
          />
        </label>
        {fileName && <span className="align-self-center small text-secondary">{fileName}</span>}
      </div>
      {result?.error && <div className="alert alert-danger py-2 small">{result.error}</div>}
      {result?.items && (
        <div className="table-responsive">
          <table className="table table-sm">
            <thead>
              <tr>
                <th>บรรทัด</th>
                <th>Username</th>
                <th>ชื่อ-นามสกุล</th>
                <th>ตำแหน่ง</th>
                <th>บทบาท / แผนก</th>
                <th>สถานะ</th>
                <th>ผลตรวจสอบ</th>
              </tr>
            </thead>
            <tbody>
              {result.items.map((i) => (
                <tr key={i.line} className={i.errors.length ? "table-danger" : ""}>
                  <td className="small">{i.line}</td>
                  <td className="small">
                    <code>{i.user.username}</code>
                  </td>
                  <td className="small">{i.user.name}</td>
                  <td className="small">{db.positions.find((p) => p.id === i.user.positionId)?.name ?? "-"}</td>
                  <td className="small">
                    {db.roles.find((r) => r.id === i.user.roleId)?.name}
                    <div className="text-secondary">{i.user.department}</div>
                  </td>
                  <td className="small">{i.user.active ? "เปิดใช้งาน" : "ปิดใช้งาน"}</td>
                  <td className="small">{i.errors.length ? <span className="text-danger">{i.errors.join(", ")}</span> : <span className="text-success">ผ่าน</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// ตำแหน่ง (Positions) และแฟ้มข้อมูล — รู้ว่ามีตำแหน่งอะไรบ้าง และแต่ละตำแหน่งเข้าถึงเอกสารอะไรบ้าง
// ---------------------------------------------------------------------------

function PositionsPage({ ctx }) {
  const { db } = ctx;
  const [tab, setTab] = useState("positions");
  const tabs = [
    ["positions", "bi-diagram-3", `ตำแหน่ง (${db.positions.length})`],
    ["members", "bi-arrow-left-right", "ย้าย/เปลี่ยนตำแหน่งบุคลากร"],
    ["folder", "bi-journal-text", "แฟ้มข้อมูล ตำแหน่ง-เอกสาร"],
  ];
  return (
    <>
      <PageHeader
        icon="bi-diagram-3"
        title="ตำแหน่งและแฟ้มข้อมูล"
        subtitle="กำหนดสิทธิ์ให้ตำแหน่ง เมื่อบุคลากรเปลี่ยนตำแหน่ง สิทธิ์จะเปลี่ยนตามตำแหน่งใหม่โดยอัตโนมัติ"
      />
      <ul className="nav nav-tabs mb-3">
        {tabs.map(([key, icon, label]) => (
          <li key={key} className="nav-item">
            <button type="button" className={`nav-link ${tab === key ? "active" : ""}`} onClick={() => setTab(key)}>
              <i className={`bi ${icon} me-1`} />
              {label}
            </button>
          </li>
        ))}
      </ul>
      {tab === "positions" && <PositionList ctx={ctx} />}
      {tab === "members" && <PositionMembers ctx={ctx} />}
      {tab === "folder" && <PositionFolder ctx={ctx} />}
    </>
  );
}

function PositionList({ ctx }) {
  const { db, commit, remote, notify, log } = ctx;
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const members = (id) => db.users.filter((u) => u.positionId === id);
  const docCount = (p) => db.documents.filter((d) => hasAccess(positionDocumentAccess(db, p, d), "meta")).length;

  const confirmDelete = () => {
    const position = deleting;
    setDeleting(null);
    if (members(position.id).length) return notify("ไม่สามารถลบตำแหน่งที่ยังมีบุคลากรอยู่ได้ กรุณาย้ายตำแหน่งก่อน", "danger");
    const entry = log("POSITION_DELETE", position.name);
    commit((d) =>
      addLogs(
        {
          ...d,
          positions: d.positions.filter((p) => p.id !== position.id),
          documents: d.documents.map((doc) => {
            if (!doc.access?.positions?.[position.id]) return doc;
            const positions = { ...doc.access.positions };
            delete positions[position.id];
            return { ...doc, access: { ...doc.access, positions } };
          }),
        },
        entry,
      ),
    );
    remote(() => api.positions.remove(position.id));
    notify(`ลบตำแหน่ง ${position.name} สำเร็จ`);
  };

  return (
    <>
      <div className="d-flex justify-content-end mb-2">
        <button type="button" className="btn btn-dark" onClick={() => setEditing({})}>
          <i className="bi bi-plus-lg me-1" />
          เพิ่มตำแหน่ง
        </button>
      </div>
      <div className="card shadow-sm border-0">
        <div className="table-responsive">
          <table className="table table-hover mb-0">
            <thead>
              <tr>
                <th>ตำแหน่ง</th>
                <th>แผนก</th>
                <th>บทบาท</th>
                <th>บุคลากร</th>
                <th className="text-center">เอกสารที่เข้าถึงได้</th>
                <th className="text-end">การกระทำ</th>
              </tr>
            </thead>
            <tbody>
              {db.positions.length === 0 && <EmptyRow colSpan={6} text="ยังไม่มีตำแหน่ง" />}
              {db.positions.map((p) => (
                <tr key={p.id}>
                  <td>
                    <div className="fw-medium">{p.name}</div>
                    <div className="small text-secondary">{p.description}</div>
                  </td>
                  <td className="small">{p.department}</td>
                  <td className="small">{db.roles.find((r) => r.id === p.roleId)?.name}</td>
                  <td className="small">{members(p.id).map((u) => u.name).join(", ") || <span className="text-secondary">ว่าง</span>}</td>
                  <td className="text-center">{docCount(p)}</td>
                  <td className="text-end text-nowrap">
                    <button type="button" className="btn btn-sm btn-outline-primary btn-icon me-1" title="แก้ไขตำแหน่งและสิทธิ์" onClick={() => setEditing(p)}>
                      <i className="bi bi-pencil" />
                    </button>
                    <button type="button" className="btn btn-sm btn-outline-danger btn-icon" title="ลบ" onClick={() => setDeleting(p)}>
                      <i className="bi bi-trash" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {editing && <PositionFormModal ctx={ctx} position={editing.id ? editing : null} onClose={() => setEditing(null)} />}
      {deleting && (
        <ConfirmModal
          title="ยืนยันการลบตำแหน่ง"
          message={
            members(deleting.id).length ? (
              <span className="text-danger">
                ตำแหน่ง <strong>{deleting.name}</strong> ยังมีบุคลากร {members(deleting.id).length} คน จึงไม่สามารถลบได้
              </span>
            ) : (
              <>
                ต้องการลบตำแหน่ง <strong>{deleting.name}</strong> ใช่หรือไม่?
              </>
            )
          }
          confirmLabel="ลบตำแหน่ง"
          onConfirm={confirmDelete}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  );
}

function PositionFormModal({ ctx, position, onClose }) {
  const { db, user, commit, remote, notify, log } = ctx;
  const [values, setValues] = useState(
    position ?? { name: "", roleId: "operator", department: db.departments[0], description: "", categoryAccess: {} },
  );
  const [error, setError] = useState("");
  const set = (key, value) => setValues((v) => ({ ...v, [key]: value }));
  const setCategoryLevel = (categoryId, level) => {
    const categoryAccess = { ...values.categoryAccess };
    if (level) categoryAccess[categoryId] = level;
    else delete categoryAccess[categoryId];
    set("categoryAccess", categoryAccess);
  };

  const submit = (e) => {
    e.preventDefault();
    const v = { ...values, name: values.name.trim(), description: values.description.trim() };
    if (!v.name) return setError("กรุณากรอกชื่อตำแหน่ง");
    if (db.positions.some((p) => p.name === v.name && p.id !== position?.id)) return setError("ชื่อตำแหน่งนี้มีอยู่แล้ว");
    const id = position?.id ?? uid();
    // สิทธิ์หมวดหมู่ที่ "เพิ่มขึ้น" ของตำแหน่ง → ส่งคำขอให้หัวหน้าแผนกเจ้าของหมวดหมู่อนุมัติ ส่วนที่ลดลงมีผลทันที
    const requests = [];
    const categoryAccess = { ...v.categoryAccess };
    for (const c of db.categories) {
      const from = positionCategoryAccess({ ...v, categoryAccess: position?.categoryAccess ?? {} }, c);
      const to = positionCategoryAccess({ ...v, categoryAccess }, c);
      if (!isRaise(from, to)) continue;
      requests.push({ categoryId: c.id, request: { id: uid(), type: "position", targetId: id, level: v.categoryAccess[c.id] ?? null, from, to, by: user.id, at: nowISO() } });
      if (position?.categoryAccess?.[c.id]) categoryAccess[c.id] = position.categoryAccess[c.id];
      else delete categoryAccess[c.id];
    }
    v.categoryAccess = categoryAccess;
    const change = (d) => ({
      ...d,
      positions: position ? d.positions.map((p) => (p.id === id ? { ...p, ...v } : p)) : [...d.positions, { ...v, id }],
    });
    if (!hasActiveAdmin(finalizeDb(change(db)))) return setError("ต้องมีผู้ดูแลระบบที่เปิดใช้งานอย่างน้อย 1 บัญชี");
    if (hasRoleApprover(db) && !hasRoleApprover(finalizeDb(change(db)))) return setError(LAST_APPROVER_ERROR);
    // เปลี่ยนบทบาท/แผนกของตำแหน่งที่มีคนอยู่ = เปลี่ยนสิทธิ์ทุกคนในตำแหน่งพร้อมกัน จึงห้ามใช้เป็นทางลัดในการแต่งตั้ง
    const members = position ? db.users.filter((u) => u.positionId === position.id) : [];
    if (position && members.length && position.department !== v.department) {
      return setError(`ตำแหน่งนี้มีบุคลากร ${members.length} คน — ย้ายแผนกของตำแหน่งที่มีคนอยู่ไม่ได้ ให้ย้ายบุคลากรทีละคน`);
    }
    const moved = position && (position.roleId !== v.roleId || position.department !== v.department);
    if (moved && members.some((u) => u.id === user.id)) return setError("ไม่สามารถเปลี่ยนบทบาท/แผนกของตำแหน่งที่ตนเองสังกัดได้");
    if (moved && members.length && isPromotion(position, v)) {
      return setError(`ตำแหน่งนี้มีบุคลากร ${members.length} คน — เปลี่ยนบทบาทระดับหัวหน้าขึ้นไปของตำแหน่งที่มีคนอยู่ไม่ได้ ให้ขอเปลี่ยนบทบาททีละคนให้ผู้บริหารอนุมัติ`);
    }
    const affected = db.users.filter((u) => u.positionId === id).length;
    const entry = log(position ? "POSITION_UPDATE" : "POSITION_CREATE", v.name, `${v.department} · ${db.roles.find((r) => r.id === v.roleId)?.name}${affected ? ` · มีผล ${affected} คน` : ""}`);
    const requestEntries = requests.map(({ categoryId, request }) =>
      log("ACCESS_REQUEST", db.categories.find((c) => c.id === categoryId)?.name, `ตำแหน่ง ${v.name}: ${ACCESS_LEVELS[request.from].label} → ${ACCESS_LEVELS[request.to].label} — รอหัวหน้าแผนกเจ้าของหมวดหมู่อนุมัติ`),
    );
    const withRequests = (cats) =>
      cats.map((c) => {
        const mine = requests.filter((r) => r.categoryId === c.id).map((r) => r.request);
        if (!mine.length) return c;
        return { ...c, pendingAccess: [...(c.pendingAccess ?? []).filter((r) => !(r.type === "position" && r.targetId === id)), ...mine] };
      });
    const nextCategories = withRequests(db.categories);
    commit((d) => addLogs({ ...change(d), categories: withRequests(d.categories) }, [entry, ...requestEntries]));
    remote(async () => {
      await (position ? api.positions.update({ ...position, ...v }) : api.positions.create({ ...v, id }));
      for (const c of nextCategories) if (requests.some((r) => r.categoryId === c.id)) await api.categories.update(c);
    });
    if (requests.length) notify(`บันทึกตำแหน่งแล้ว — สิทธิ์ที่เพิ่มขึ้น ${requests.length} หมวดหมู่ ส่งให้หัวหน้าแผนกเจ้าของหมวดหมู่อนุมัติ`, "info");
    else notify(affected ? `บันทึกตำแหน่งสำเร็จ สิทธิ์ของบุคลากร ${affected} คนถูกปรับตาม` : "บันทึกตำแหน่งสำเร็จ");
    onClose();
  };

  return (
    <Modal
      size="lg"
      title={position ? `แก้ไขตำแหน่ง ${position.name}` : "เพิ่มตำแหน่ง"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-light" onClick={onClose}>
            ยกเลิก
          </button>
          <button type="submit" form="position-form" className="btn btn-dark">
            บันทึก
          </button>
        </>
      }
    >
      <form id="position-form" onSubmit={submit} noValidate>
        <div className="row g-3">
          <div className="col-md-6">
            <label className="form-label small">ชื่อตำแหน่ง *</label>
            <input className="form-control" value={values.name} onChange={(e) => set("name", e.target.value)} />
          </div>
          <div className="col-md-6">
            <label className="form-label small">แผนก *</label>
            <select className="form-select" value={values.department} onChange={(e) => set("department", e.target.value)}>
              {db.departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>
          <div className="col-md-6">
            <label className="form-label small">บทบาท (สิทธิ์การใช้ฟังก์ชัน) *</label>
            <select className="form-select" value={values.roleId} onChange={(e) => set("roleId", e.target.value)}>
              {db.roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
          <div className="col-md-6">
            <label className="form-label small">รายละเอียด</label>
            <input className="form-control" value={values.description} onChange={(e) => set("description", e.target.value)} />
          </div>
          <div className="col-12">
            <label className="form-label small fw-semibold">สิทธิ์การเข้าถึงเอกสารของตำแหน่งนี้ (รายหมวดหมู่)</label>
            {values.roleId === "admin" ? (
              <div className="small text-secondary">ตำแหน่งที่มีบทบาทผู้ดูแลระบบเข้าถึงเอกสารได้ทั้งหมด</div>
            ) : (
              <table className="table table-sm">
                <thead>
                  <tr>
                    <th>หมวดหมู่</th>
                    <th>ค่าเริ่มต้นตามบทบาท/แผนก</th>
                    <th style={{ width: 200 }}>สิทธิ์ของตำแหน่ง</th>
                  </tr>
                </thead>
                <tbody>
                  {db.categories.map((c) => (
                    <tr key={c.id}>
                      <td className="small">
                        {c.icon} {c.name}
                        <div className="text-secondary">{c.department || "ทุกแผนก"}</div>
                      </td>
                      <td>
                        <AccessBadge level={defaultAccess(values, c)} />
                      </td>
                      <td>
                        <select className="form-select form-select-sm" value={values.categoryAccess[c.id] ?? ""} onChange={(e) => setCategoryLevel(c.id, e.target.value)}>
                          <option value="">ใช้ค่าเริ่มต้น</option>
                          {ASSIGNABLE_LEVELS.map(([key, cfg]) => (
                            <option key={key} value={key}>
                              {cfg.label}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
        {error && <div className="alert alert-danger py-2 small mb-0">{error}</div>}
      </form>
    </Modal>
  );
}

// สามารถเปลี่ยนตำแหน่งได้ — คนเปลี่ยนตามตำแหน่ง (สิทธิ์ใหม่มีผลทันที)
function PositionMembers({ ctx }) {
  const { db, user, commit, remote, notify, log } = ctx;
  const [keyword, setKeyword] = useState("");
  const positionName = (id) => db.positions.find((p) => p.id === id)?.name ?? "ไม่ระบุตำแหน่ง";
  const docCount = (u) => db.documents.filter((d) => hasAccess(documentAccess(db, u, d), "meta")).length;
  const k = keyword.trim().toLowerCase();
  const users = db.users.filter((u) => !k || [u.name, u.username, positionName(u.positionId)].some((v) => v.toLowerCase().includes(k)));

  const move = (target, positionId) => {
    if (target.id === user.id) return notify("ไม่สามารถเปลี่ยนตำแหน่งของตนเองได้", "danger");
    const requested = resolveAssignment(db, { positionId, roleId: target.roleId, department: target.department });
    if (isPromotion(resolveAssignment(db, { ...target, positionId: target.positionId ?? "" }), requested)) {
      const blocked = managerLimitError(db, target.id, requested) ?? (hasRoleApprover(db) ? null : "ยังไม่มีผู้บริหารที่อนุมัติการแต่งตั้งได้");
      if (blocked) return notify(blocked, "danger");
      const next = { ...target, pendingRole: { ...requested, by: user.id, at: nowISO(), activate: false } };
      const entry = log("ROLE_REQUEST", target.username, `ขอเปลี่ยนบทบาทเป็น ${assignmentLabel(db, requested)} — รอผู้บริหารอนุมัติ`);
      commit((d) => addLogs({ ...d, users: d.users.map((u) => (u.id === target.id ? next : u)) }, entry));
      remote(() => api.users.update(userPayload(next)));
      return notify(`ส่งคำขอเปลี่ยนบทบาท ${target.name} เป็น ${assignmentLabel(db, requested)} ให้ผู้บริหารอนุมัติแล้ว`, "info");
    }
    const change = (d) => ({ ...d, users: d.users.map((u) => (u.id === target.id ? { ...u, positionId } : u)) });
    const next = finalizeDb(change(db));
    if (!hasActiveAdmin(next)) return notify("ต้องมีผู้ดูแลระบบที่เปิดใช้งานอย่างน้อย 1 บัญชี", "danger");
    if (hasRoleApprover(db) && !hasRoleApprover(next)) return notify(LAST_APPROVER_ERROR, "danger");
    const after = next.users.find((u) => u.id === target.id);
    const entry = log("USER_POSITION", target.username, `${positionName(target.positionId)} → ${positionName(positionId)}`);
    commit((d) => addLogs(change(d), entry));
    remote(() => api.users.update(userPayload({ ...target, positionId })));
    notify(`ย้าย ${target.name} ไปตำแหน่ง ${positionName(positionId)} แล้ว — เข้าถึงเอกสารได้ ${docCount(after)} รายการ`);
  };

  return (
    <div className="card shadow-sm border-0">
      <div className="card-body pb-0">
        <input className="form-control" style={{ maxWidth: 360 }} placeholder="ค้นหาชื่อหรือตำแหน่ง" value={keyword} onChange={(e) => setKeyword(e.target.value)} />
      </div>
      <div className="table-responsive">
        <table className="table table-hover mb-0 mt-2">
          <thead>
            <tr>
              <th>บุคลากร</th>
              <th>บทบาท / แผนก (ตามตำแหน่ง)</th>
              <th style={{ minWidth: 240 }}>ตำแหน่ง</th>
              <th className="text-center">เอกสารที่เข้าถึงได้</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className={u.active ? "" : "text-secondary"}>
                <td>
                  {u.name}
                  <div className="small">
                    <code>{u.username}</code>
                  </div>
                </td>
                <td className="small">
                  {db.roles.find((r) => r.id === u.roleId)?.name}
                  <div className="text-secondary">{u.department}</div>
                  {u.pendingRole && <span className="badge text-bg-warning fw-normal">รออนุมัติ: {assignmentLabel(db, u.pendingRole)}</span>}
                </td>
                <td>
                  <select className="form-select form-select-sm" value={u.positionId ?? ""} disabled={u.id === user.id} onChange={(e) => move(u, e.target.value)}>
                    <option value="">ไม่ระบุตำแหน่ง</option>
                    {db.positions.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} · {p.department}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="text-center">{docCount(u)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function buildPositionFolder(db, viewer) {
  const catName = (id) => db.categories.find((c) => c.id === id)?.name ?? "-";
  const hidden = (d) => viewer?.roleId === "admin" && !!db.categories.find((c) => c.id === d.categoryId)?.confidential;
  return db.positions.map((p) => ({
    position: p,
    members: db.users.filter((u) => u.positionId === p.id),
    documents: db.documents
      .filter((d) => !hidden(d))
      .map((d) => ({ doc: d, level: positionDocumentAccess(db, p, d), category: catName(d.categoryId) }))
      .filter((x) => x.level !== "none")
      .sort((a, b) => a.doc.code.localeCompare(b.doc.code)),
  }));
}

// แฟ้มข้อมูล: มีตำแหน่งอะไรบ้าง และแต่ละตำแหน่งเข้าถึงเอกสารอะไรบ้าง
function PositionFolder({ ctx }) {
  const { db, commit, recordRemote, log, openDocument } = ctx;
  const [selected, setSelected] = useState(db.positions[0]?.id ?? "");
  const folder = buildPositionFolder(db, ctx.user);
  const current = folder.find((f) => f.position.id === selected) ?? folder[0];
  const roleName = (id) => db.roles.find((r) => r.id === id)?.name ?? id;

  const sections = () => [
    {
      name: "สรุปตำแหน่ง",
      columns: ["ตำแหน่ง", "แผนก", "บทบาท", "บุคลากร", "จำนวนเอกสารที่เข้าถึงได้"],
      rows: folder.map((f) => [f.position.name, f.position.department, roleName(f.position.roleId), f.members.map((u) => u.name).join(", ") || "-", f.documents.length]),
    },
    {
      name: "ตำแหน่ง-หมวดหมู่",
      columns: ["ตำแหน่ง", ...db.categories.map((c) => c.name)],
      rows: db.positions.map((p) => [p.name, ...db.categories.map((c) => ACCESS_LEVELS[positionCategoryAccess(p, c)].label)]),
    },
    {
      name: "ตำแหน่ง-เอกสาร",
      columns: ["ตำแหน่ง", "รหัสเอกสาร", "ชื่อเอกสาร", "หมวดหมู่", "สิทธิ์", "สิทธิ์เฉพาะเอกสาร"],
      rows: folder.flatMap((f) =>
        f.documents.map((x) => [f.position.name, x.doc.code, x.doc.name, x.category, ACCESS_LEVELS[x.level].label, x.doc.access?.mode === "custom" ? "ใช่" : "-"]),
      ),
    },
  ];

  const exportFolder = (type) => {
    if (type === "excel") exportExcel(`position-folder-${todayISO()}`, sections());
    else exportPdf("แฟ้มข้อมูล ตำแหน่งและเอกสาร", sections());
    const entry = log("REPORT_EXPORT", "แฟ้มข้อมูล ตำแหน่ง-เอกสาร", type === "excel" ? "Excel" : "PDF");
    commit((d) => addLogs(d, entry));
    recordRemote(entry);
  };

  return (
    <>
      <div className="card shadow-sm border-0 mb-3">
        <div className="card-header bg-white fw-semibold d-flex flex-wrap gap-2 justify-content-between align-items-center">
          <span>ภาพรวมสิทธิ์ ตำแหน่ง × หมวดหมู่</span>
          <div className="d-flex gap-2">
            <ExportButtons onExcel={() => exportFolder("excel")} onPdf={() => exportFolder("pdf")} />
          </div>
        </div>
        <div className="table-responsive">
          <table className="table table-sm mb-0">
            <thead>
              <tr>
                <th>ตำแหน่ง</th>
                {db.categories.map((c) => (
                  <th key={c.id} className="text-center">
                    {c.icon} {c.name}
                  </th>
                ))}
                <th className="text-center">เอกสาร</th>
              </tr>
            </thead>
            <tbody>
              {folder.map((f) => (
                <tr key={f.position.id} role="button" className={f.position.id === current?.position.id ? "table-active" : ""} onClick={() => setSelected(f.position.id)}>
                  <td className="small">
                    <div className="fw-medium">{f.position.name}</div>
                    <div className="text-secondary">{f.members.length} คน</div>
                  </td>
                  {db.categories.map((c) => (
                    <td key={c.id} className="text-center">
                      <AccessBadge level={positionCategoryAccess(f.position, c)} />
                    </td>
                  ))}
                  <td className="text-center fw-semibold">{f.documents.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {current && (
        <div className="card shadow-sm border-0">
          <div className="card-header bg-white">
            <div className="fw-semibold">
              <i className="bi bi-journal-text me-2" />
              แฟ้มข้อมูลตำแหน่ง: {current.position.name}
            </div>
            <div className="small text-secondary">
              {current.position.department} · {roleName(current.position.roleId)} · บุคลากร: {current.members.map((u) => u.name).join(", ") || "ว่าง"}
            </div>
          </div>
          <div className="table-responsive">
            <table className="table table-sm table-hover mb-0">
              <thead>
                <tr>
                  <th>รหัส</th>
                  <th>ชื่อเอกสาร</th>
                  <th>หมวดหมู่</th>
                  <th>เวอร์ชัน</th>
                  <th>สิทธิ์ของตำแหน่ง</th>
                </tr>
              </thead>
              <tbody>
                {current.documents.length === 0 && <EmptyRow colSpan={5} text="ตำแหน่งนี้ยังไม่มีสิทธิ์เข้าถึงเอกสาร" />}
                {current.documents.map(({ doc, level, category }) => (
                  <tr key={doc.id} role="button" onClick={() => openDocument(doc)}>
                    <td className="small text-nowrap">{doc.code}</td>
                    <td className="small">
                      {doc.name}
                      {doc.access?.mode === "custom" && <i className="bi bi-shield-lock text-warning ms-1" title="กำหนดสิทธิ์เฉพาะเอกสาร" />}
                    </td>
                    <td className="small">{category}</td>
                    <td className="small">v{currentVersion(doc).version}</td>
                    <td>
                      <AccessBadge level={level} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// 3.3 ระบบกำหนดสิทธิ์การใช้งาน (Role-Based Access Control)
// ---------------------------------------------------------------------------

function AccessPage({ ctx }) {
  const { db, user, commit, remote, notify, log } = ctx;
  const [categoryId, setCategoryId] = useState(db.categories[0]?.id ?? "");
  const category = db.categories.find((c) => c.id === categoryId);
  const staff = db.users.filter((u) => u.roleId !== "admin");
  const roleName = (id) => db.roles.find((r) => r.id === id)?.name ?? id;

  const toggleRolePermission = (role, perm) => {
    if (PROTECTED_KEYS.includes(perm.key)) return notify("สิทธิ์อนุมัติผูกกับบทบาทจริง แก้ไขไม่ได้", "danger");
    const enabled = role.permissions.includes(perm.key);
    const permissions = enabled ? role.permissions.filter((p) => p !== perm.key) : [...role.permissions, perm.key];
    remote(() => api.roles.updatePermissions(role.id, permissions));
    const entry = log("ROLE_UPDATE", role.name, `${enabled ? "ยกเลิก" : "เพิ่ม"}สิทธิ์: ${perm.label}`);
    commit((d) =>
      addLogs(
        {
          ...d,
          roles: d.roles.map((r) =>
            r.id === role.id
              ? { ...r, permissions: enabled ? r.permissions.filter((p) => p !== perm.key) : [...r.permissions, perm.key] }
              : r,
          ),
        },
        entry,
      ),
    );
  };

  const setOverride = (target, level) => {
    const userPermissions = { ...category.userPermissions };
    if (level) userPermissions[target.id] = level;
    else delete userPermissions[target.id];
    const from = effectiveAccess(db, target, category);
    const to = effectiveAccess(db, target, { ...category, userPermissions });
    // เพิ่มสิทธิ์ = ส่งคำขอให้หัวหน้าแผนกเจ้าของหมวดหมู่อนุมัติ · ลดสิทธิ์ = มีผลทันที
    if (isRaise(from, to)) {
      const request = { id: uid(), type: "user", targetId: target.id, level: level || null, from, to, by: user.id, at: nowISO() };
      const next = { ...category, pendingAccess: [...(category.pendingAccess ?? []).filter((r) => !(r.type === "user" && r.targetId === target.id)), request] };
      const entry = log("ACCESS_REQUEST", category.name, `${target.name}: ${ACCESS_LEVELS[from].label} → ${ACCESS_LEVELS[to].label} — รอหัวหน้าแผนกเจ้าของหมวดหมู่อนุมัติ`);
      commit((d) => addLogs({ ...d, categories: d.categories.map((c) => (c.id === category.id ? next : c)) }, entry));
      remote(() => api.categories.update(next));
      return notify("ส่งคำขอเพิ่มสิทธิ์ให้หัวหน้าแผนกเจ้าของหมวดหมู่อนุมัติแล้ว", "info");
    }
    remote(() => api.categories.setUserAccess(category.id, target.id, level));
    const entry = log("ACCESS_UPDATE", category.name, `${target.name}: ${level ? ACCESS_LEVELS[level].label : "ใช้ค่าตามบทบาท/แผนก"}`);
    commit((d) =>
      addLogs(
        {
          ...d,
          categories: d.categories.map((c) => {
            if (c.id !== category.id) return c;
            const userPermissions = { ...c.userPermissions };
            if (level) userPermissions[target.id] = level;
            else delete userPermissions[target.id];
            return { ...c, userPermissions };
          }),
        },
        entry,
      ),
    );
    notify("อัปเดตสิทธิ์สำเร็จ");
  };

  return (
    <>
      <PageHeader icon="bi-shield-lock" title="บทบาทและสิทธิ์การเข้าถึง" subtitle="กำหนดสิทธิ์การใช้งานฟังก์ชันตามบทบาท และสิทธิ์การเข้าถึงเอกสารตามหมวดหมู่/แผนก" />

      <div className="card shadow-sm border-0 mb-4">
        <div className="card-header bg-white fw-semibold">1. สิทธิ์การใช้งานฟังก์ชันตามบทบาท (Roles &amp; Permissions)</div>
        <div className="table-responsive">
          <table className="table mb-0">
            <thead>
              <tr>
                <th>สิทธิ์ (Permission)</th>
                {db.roles.map((r) => (
                  <th key={r.id} className="text-center">
                    {r.name}
                    <div className="fw-normal small text-secondary">{db.users.filter((u) => u.roleId === r.id).length} ผู้ใช้</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {SYSTEM_PERMISSIONS.map((p) => (
                <tr key={p.key}>
                  <td>
                    {p.label}
                    <div className="small text-secondary">
                      <code>{p.key}</code>
                    </div>
                  </td>
                  {db.roles.map((r) => (
                    <td key={r.id} className="text-center">
                      <input
                        type="checkbox"
                        className="form-check-input"
                        checked={r.permissions.includes(p.key)}
                        disabled={r.locked || PROTECTED_KEYS.includes(p.key)}
                        title={PROTECTED_KEYS.includes(p.key) ? "สิทธิ์อนุมัติผูกกับบทบาทจริง แก้ไขไม่ได้" : undefined}
                        onChange={() => toggleRolePermission(r, p)}
                        aria-label={`${r.name} ${p.label}`}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="card-footer bg-white small text-secondary">
          สิทธิ์ของผู้ดูแลระบบถูกล็อกไว้ (แก้ไขไม่ได้) · Flow เอกสาร: พนักงานที่มีสิทธิ์ “อัปโหลด/แก้ไข” ส่งเอกสาร → หัวหน้าที่มีสิทธิ์ “อนุมัติ” ในหมวดหมู่นั้นเป็นผู้อนุมัติ
        </div>
      </div>

      <div className="card shadow-sm border-0 mb-4">
        <div className="card-header bg-white fw-semibold">
          <i className="bi bi-person-gear me-2" />
          ขอบเขตสิทธิ์ของผู้ดูแลระบบต่อเอกสาร (สิทธิ์ต่ำสุด: ดูข้อมูลเอกสารเท่านั้น)
        </div>
        <div className="card-body row g-3 small">
          <div className="col-md-6">
            <div className="fw-semibold text-success mb-1">
              <i className="bi bi-eye me-1" />
              มองเห็นได้
            </div>
            <ul className="mb-0">
              {ADMIN_SCOPE.canSee.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
          <div className="col-md-6">
            <div className="fw-semibold text-danger mb-1">
              <i className="bi bi-slash-circle me-1" />
              ทำไม่ได้
            </div>
            <ul className="mb-0">
              {ADMIN_SCOPE.cannot.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      <div className="card shadow-sm border-0">
        <div className="card-header bg-white fw-semibold d-flex flex-wrap gap-2 align-items-center justify-content-between">
          <span>2. สิทธิ์การเข้าถึงเอกสารรายหมวดหมู่ (ตามโครงสร้างองค์กร)</span>
          <select className="form-select form-select-sm w-auto" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            {db.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.icon} {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="card-body small bg-light">
          <strong>สิทธิ์เริ่มต้นตามบทบาทและแผนก:</strong> ผู้บริหาร — ทุกหมวดหมู่: ดาวน์โหลดได้ (อนุมัติเอกสารแทนแผนกที่ไม่มีหัวหน้า และอนุมัติการแต่งตั้ง) · หัวหน้าแผนก — แผนกตนเอง: อัปโหลด/แก้ไข และอนุมัติ, หมวดหมู่ใช้ร่วมกัน: ดาวน์โหลดได้, แผนกอื่น: ไม่มีสิทธิ์ (ต้องได้รับสิทธิ์ที่ผ่านการอนุมัติ) ·
          พนักงาน — แผนกตนเอง: อัปโหลด/แก้ไข (ส่งให้หัวหน้าอนุมัติ), หมวดหมู่ใช้ร่วมกัน: อ่านอย่างเดียว, แผนกอื่น: ไม่มีสิทธิ์ · ผู้ดูแลระบบ: ดูข้อมูลเอกสารเท่านั้น (เปิดเนื้อหาไฟล์ไม่ได้) · ตำแหน่งสามารถกำหนดสิทธิ์ทับค่าเริ่มต้นได้ (เมนูตำแหน่ง)
          และผู้ดูแลระบบกำหนดสิทธิ์รายบุคคลทับได้อีกชั้น · ลำดับ: รายบุคคล &gt; ตำแหน่ง &gt; บทบาท/แผนก
        </div>
        {category ? (
          <div className="table-responsive">
            <table className="table mb-0">
              <thead>
                <tr>
                  <th>ผู้ใช้งาน</th>
                  <th>ตำแหน่ง / แผนก</th>
                  <th>สิทธิ์ตามตำแหน่ง</th>
                  <th>กำหนดสิทธิ์รายบุคคล</th>
                  <th>สิทธิ์ที่ใช้จริง</th>
                </tr>
              </thead>
              <tbody>
                {staff.length === 0 && <EmptyRow colSpan={5} text="ไม่มีผู้ใช้งานทั่วไป" />}
                {staff.map((u) => (
                  <tr key={u.id} className={u.active ? "" : "text-secondary"}>
                    <td>
                      {u.name}
                      <div className="small">
                        <code>{u.username}</code>
                        {!u.active && <span className="ms-1">(ปิดใช้งาน)</span>}
                      </div>
                    </td>
                    <td className="small">
                      {db.positions.find((p) => p.id === u.positionId)?.name ?? roleName(u.roleId)}
                      <div className="text-secondary">{u.department}</div>
                    </td>
                    <td>
                      <AccessBadge
                        level={(() => {
                          const p = db.positions.find((x) => x.id === u.positionId);
                          return p ? positionCategoryAccess(p, category) : defaultAccess(u, category);
                        })()}
                      />
                    </td>
                    <td>
                      <select
                        className="form-select form-select-sm"
                        style={{ minWidth: 170 }}
                        value={category.userPermissions?.[u.id] ?? ""}
                        onChange={(e) => setOverride(u, e.target.value)}
                      >
                        <option value="">ใช้ค่าตามตำแหน่ง</option>
                        {ASSIGNABLE_LEVELS.map(([key, cfg]) => (
                          <option key={key} value={key}>
                            {cfg.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <AccessBadge level={effectiveAccess(db, u, category)} />
                      {(category.pendingAccess ?? []).some((r) => r.type === "user" && r.targetId === u.id) && (
                        <div className="small text-warning-emphasis">
                          <i className="bi bi-hourglass-split me-1" />
                          รออนุมัติเพิ่มสิทธิ์
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="card-body text-secondary">ยังไม่มีหมวดหมู่เอกสาร</div>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// 3.9 ระบบบันทึกประวัติการใช้งาน (Activity Log)
// ---------------------------------------------------------------------------

function LogTable({ logs, compact = false }) {
  return (
    <div className="table-responsive">
      <table className="table table-sm table-hover mb-0">
        <thead>
          <tr>
            <th>เมื่อไหร่</th>
            <th>ใคร</th>
            <th>ทำอะไร</th>
            <th>รายการ</th>
            {!compact && <th>รายละเอียด</th>}
            {!compact && <th>ที่ไหน</th>}
          </tr>
        </thead>
        <tbody>
          {logs.length === 0 && <EmptyRow colSpan={compact ? 4 : 6} text="ยังไม่มีประวัติการใช้งาน" />}
          {logs.map((l) => (
            <tr key={l.id}>
              <td className="small text-nowrap">{formatDateTime(l.at)}</td>
              <td className="small">
                {l.userName}
                <div className="text-secondary">
                  <code>{l.username}</code>
                </div>
              </td>
              <td>
                <span className={`badge text-bg-${ACTIONS[l.action]?.color ?? "secondary"}`}>{ACTIONS[l.action]?.label ?? l.action}</span>
              </td>
              <td className="small">{l.target}</td>
              {!compact && <td className="small text-secondary">{l.detail || "-"}</td>}
              {!compact && <td className="small text-secondary text-nowrap">{l.location}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const logRow = (l) => [formatDateTime(l.at), l.userName, l.username, ACTIONS[l.action]?.label ?? l.action, l.target, l.detail, l.location];
const LOG_COLUMNS = ["เมื่อไหร่", "ชื่อผู้ใช้งาน", "Username", "การกระทำ", "รายการ", "รายละเอียด", "ที่ไหน"];

function LogsPage({ ctx }) {
  const { db, commit, recordRemote, log } = ctx;
  const [keyword, setKeyword] = useState("");
  const [userId, setUserId] = useState("");
  const [action, setAction] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);

  const k = keyword.trim().toLowerCase();
  const logs = db.activityLogs.filter((l) => {
    if (userId && l.userId !== userId) return false;
    if (action && l.action !== action) return false;
    const day = isoToLocalDate(l.at);
    if (dateFrom && day < dateFrom) return false;
    if (dateTo && day > dateTo) return false;
    if (k && ![l.userName, l.username, l.target, l.detail].some((v) => v?.toLowerCase().includes(k))) return false;
    return true;
  });

  const exportLogs = (type) => {
    const sheet = { name: "ประวัติการใช้งาน", columns: LOG_COLUMNS, rows: logs.map(logRow) };
    if (type === "excel") exportExcel(`activity-log-${todayISO()}`, [sheet]);
    else exportPdf("รายงานประวัติการใช้งาน (Activity Log)", [sheet]);
    const entry = log("REPORT_EXPORT", "ประวัติการใช้งาน", `${type === "excel" ? "Excel" : "PDF"} · ${logs.length} รายการ`);
    commit((d) => addLogs(d, entry));
    recordRemote(entry);
  };

  return (
    <>
      <PageHeader
        icon="bi-clock-history"
        title="ประวัติการใช้งาน (Activity Log)"
        subtitle="บันทึกว่าใคร ทำอะไร ที่ไหน เมื่อไหร่ เพื่อการตรวจสอบย้อนหลัง (Audit Trail)"
        actions={<ExportButtons onExcel={() => exportLogs("excel")} onPdf={() => exportLogs("pdf")} />}
      />
      <div className="card shadow-sm border-0 mb-3">
        <div className="card-body row g-2">
          <div className="col-md-4 col-xl-3">
            <label className="form-label small mb-1">ค้นหา</label>
            <input className="form-control" value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="ชื่อผู้ใช้ รายการ รายละเอียด" />
          </div>
          <div className="col-md-4 col-xl-2">
            <label className="form-label small mb-1">ผู้ใช้งาน</label>
            <select className="form-select" value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">ทั้งหมด</option>
              {db.users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </div>
          <div className="col-md-4 col-xl-3">
            <label className="form-label small mb-1">การกระทำ</label>
            <select className="form-select" value={action} onChange={(e) => setAction(e.target.value)}>
              <option value="">ทั้งหมด</option>
              {Object.entries(ACTIONS).map(([key, cfg]) => (
                <option key={key} value={key}>
                  {cfg.label}
                </option>
              ))}
            </select>
          </div>
          <div className="col-6 col-xl-2">
            <label className="form-label small mb-1">ตั้งแต่</label>
            <input type="date" className="form-control" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
          </div>
          <div className="col-6 col-xl-2">
            <label className="form-label small mb-1">ถึง</label>
            <input type="date" className="form-control" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="card shadow-sm border-0">
        <div className="card-header bg-white small text-secondary">พบ {logs.length} รายการ</div>
        <LogTable logs={logs.slice(0, limit)} />
        {logs.length > limit && (
          <div className="card-footer bg-white text-center">
            <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setLimit((n) => n + PAGE_SIZE)}>
              แสดงเพิ่มอีก {Math.min(PAGE_SIZE, logs.length - limit)} รายการ
            </button>
          </div>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// 3.10 ระบบจัดทำรายงาน (Reporting)
// ---------------------------------------------------------------------------

function buildReport(db, dateFrom, dateTo) {
  const warnDays = db.settings.reviewWarnDays;
  const statusOf = (d) => reviewStatus(d.reviewDate, warnDays);
  const docsIn = (pred) => db.documents.filter(pred);
  const logs = db.activityLogs.filter((l) => {
    const day = isoToLocalDate(l.at);
    return (!dateFrom || day >= dateFrom) && (!dateTo || day <= dateTo);
  });
  const countBy = (items, keyFn) => items.reduce((m, x) => m.set(keyFn(x), (m.get(keyFn(x)) ?? 0) + 1), new Map());
  const byAction = countBy(logs, (l) => l.action);
  const byUser = countBy(logs, (l) => l.username);
  const reviewDocs = db.documents.filter((d) => ["due", "overdue"].includes(statusOf(d))).sort((a, b) => a.reviewDate.localeCompare(b.reviewDate));

  return [
    {
      name: "สรุปภาพรวม",
      columns: ["รายการ", "จำนวน"],
      rows: [
        ["จำนวนเอกสารทั้งหมด", db.documents.length],
        ["จำนวนไฟล์ทุกเวอร์ชัน", db.documents.reduce((n, d) => n + d.versions.length, 0)],
        ["จำนวนหมวดหมู่", db.categories.length],
        ["จำนวนผู้ใช้งานทั้งหมด", db.users.length],
        ["ผู้ใช้งานที่เปิดใช้งาน", db.users.filter((u) => u.active).length],
        ["ผู้ใช้งานที่ปิดใช้งาน", db.users.filter((u) => !u.active).length],
        ["เอกสารใกล้ถึงกำหนดตรวจทาน", db.documents.filter((d) => statusOf(d) === "due").length],
        ["เอกสารเลยกำหนดตรวจทาน", db.documents.filter((d) => statusOf(d) === "overdue").length],
        [`จำนวนการใช้งานระบบ (${formatDate(dateFrom)} - ${formatDate(dateTo)})`, logs.length],
      ],
    },
    {
      name: "เอกสารแยกตามหมวดหมู่",
      columns: ["หมวดหมู่", "แผนกเจ้าของ", "จำนวนเอกสาร", "ขนาดรวม", "ใกล้ถึงกำหนด", "เลยกำหนด"],
      rows: db.categories.map((c) => {
        const docs = docsIn((d) => d.categoryId === c.id);
        return [
          c.name,
          c.department || "ทุกแผนก",
          docs.length,
          formatSize(docs.reduce((n, d) => n + currentVersion(d).fileSize, 0)),
          docs.filter((d) => statusOf(d) === "due").length,
          docs.filter((d) => statusOf(d) === "overdue").length,
        ];
      }),
    },
    {
      name: "เอกสารแยกตามแผนก",
      columns: ["แผนก", "จำนวนหมวดหมู่", "จำนวนเอกสาร", "จำนวนผู้ใช้งาน"],
      rows: ["", ...db.departments].map((dept) => {
        const cats = db.categories.filter((c) => (c.department || "") === dept).map((c) => c.id);
        return [
          dept || "ทุกแผนก (ใช้ร่วมกัน)",
          cats.length,
          docsIn((d) => cats.includes(d.categoryId)).length,
          dept ? db.users.filter((u) => u.department === dept).length : "-",
        ];
      }),
    },
    {
      name: "ผู้ใช้งานแยกตามตำแหน่ง",
      columns: ["ตำแหน่ง", "แผนก", "จำนวนผู้ใช้", "เอกสารที่เข้าถึงได้"],
      rows: db.positions.map((p) => [
        p.name,
        p.department,
        db.users.filter((u) => u.positionId === p.id).length,
        db.documents.filter((d) => hasAccess(positionDocumentAccess(db, p, d), "meta")).length,
      ]),
    },
    {
      name: "ผู้ใช้งานแยกตามบทบาท",
      columns: ["บทบาท", "จำนวนผู้ใช้", "เปิดใช้งาน", "ปิดใช้งาน"],
      rows: db.roles.map((r) => {
        const users = db.users.filter((u) => u.roleId === r.id);
        return [r.name, users.length, users.filter((u) => u.active).length, users.filter((u) => !u.active).length];
      }),
    },
    {
      name: "สถิติการใช้งานตามประเภท",
      columns: ["การกระทำ", "จำนวนครั้ง"],
      rows: [...byAction.entries()].sort((a, b) => b[1] - a[1]).map(([a, n]) => [ACTIONS[a]?.label ?? a, n]),
    },
    {
      name: "สถิติการใช้งานรายบุคคล",
      columns: ["ผู้ใช้งาน", "Username", "จำนวนครั้ง", "ใช้งานล่าสุด"],
      rows: [...byUser.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([username, n]) => {
          const last = logs.find((l) => l.username === username);
          return [last?.userName ?? username, username, n, formatDateTime(last?.at)];
        }),
    },
    {
      name: "เอกสารที่ต้องตรวจทาน",
      columns: ["รหัส", "ชื่อเอกสาร", "หมวดหมู่", "ผู้รับผิดชอบ", "กำหนดตรวจทาน", "สถานะ"],
      rows: reviewDocs.map((d) => [
        d.code,
        d.name,
        db.categories.find((c) => c.id === d.categoryId)?.name ?? "-",
        db.users.find((u) => u.id === d.ownerId)?.name ?? "-",
        formatDate(d.reviewDate),
        reviewText(d.reviewDate),
      ]),
    },
  ];
}

function ReportsPage({ ctx }) {
  const { db, commit, recordRemote, log } = ctx;
  const [dateFrom, setDateFrom] = useState(() => addDaysISO(-30));
  const [dateTo, setDateTo] = useState(todayISO);
  // ผู้ดูแลระบบไม่เห็นเอกสารในหมวดหมู่ลับ รายงานของแอดมินจึงไม่นับ/ไม่แสดงเอกสารเหล่านั้น
  const reportDb =
    ctx.user.roleId === "admin"
      ? { ...db, documents: db.documents.filter((d) => !db.categories.find((c) => c.id === d.categoryId)?.confidential) }
      : db;
  const sections = buildReport(reportDb, dateFrom, dateTo);
  const [summary, ...details] = sections;

  const exportReport = (type) => {
    if (type === "excel") exportExcel(`fdms-report-${todayISO()}`, sections);
    else exportPdf("รายงานสรุประบบจัดการคลังเอกสารโรงงาน", sections);
    const entry = log("REPORT_EXPORT", "รายงานสรุประบบ", type === "excel" ? "Excel" : "PDF");
    commit((d) => addLogs(d, entry));
    recordRemote(entry);
  };

  return (
    <>
      <PageHeader
        icon="bi-bar-chart-line"
        title="รายงาน (Reporting)"
        subtitle="สรุปจำนวนเอกสาร ผู้ใช้งาน และสถิติการใช้งานระบบ ส่งออกเป็น PDF และ Microsoft Excel"
        actions={<ExportButtons onExcel={() => exportReport("excel")} onPdf={() => exportReport("pdf")} />}
      />
      <div className="card shadow-sm border-0 mb-3">
        <div className="card-body row g-2 align-items-end">
          <div className="col-auto">
            <label className="form-label small mb-1">ช่วงเวลาสถิติการใช้งาน ตั้งแต่</label>
            <input type="date" className="form-control" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
          </div>
          <div className="col-auto">
            <label className="form-label small mb-1">ถึง</label>
            <input type="date" className="form-control" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
          </div>
          <div className="col small text-secondary">
            ไฟล์ PDF จะเปิดหน้าต่างพิมพ์ของเบราว์เซอร์ — เลือกปลายทาง "บันทึกเป็น PDF (Save as PDF)"
          </div>
        </div>
      </div>

      <div className="row g-3 mb-3">
        {summary.rows.slice(0, 4).map(([label, value]) => (
          <div key={label} className="col-6 col-xl-3">
            <div className="card stat-card shadow-sm h-100">
              <div className="card-body">
                <div className="small text-secondary">{label}</div>
                <div className="fs-4 fw-semibold">{value}</div>
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="row g-3">
        <div className="col-12 col-xl-6">
          <ReportCard section={summary} />
        </div>
        {details.map((s) => (
          <div key={s.name} className="col-12 col-xl-6">
            <ReportCard section={s} />
          </div>
        ))}
      </div>
    </>
  );
}

function ReportCard({ section }) {
  return (
    <div className="card shadow-sm border-0 h-100">
      <div className="card-header bg-white fw-semibold">{section.name}</div>
      <div className="table-responsive">
        <table className="table table-sm mb-0">
          <thead>
            <tr>
              {section.columns.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {section.rows.length === 0 && <EmptyRow colSpan={section.columns.length} text="ไม่มีข้อมูล" />}
            {section.rows.map((r, i) => (
              <tr key={i}>
                {r.map((v, j) => (
                  <td key={j} className={typeof v === "number" ? "text-end" : "small"}>
                    {v}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ตั้งค่าระบบ + 4.1.4 การสำรองและกู้คืนข้อมูล (Backup and Recovery)
// ---------------------------------------------------------------------------

function SettingsPage({ ctx }) {
  const { db, commit, remote, notify, log } = ctx;
  const [settings, setSettings] = useState(db.settings);
  const [autoBackups, setAutoBackups] = useState(readAutoBackups);
  const [busy, setBusy] = useState(false);
  const [pendingRestore, setPendingRestore] = useState(null); // { source, db, files }
  const restoreInput = useRef(null);

  const saveSettings = (e) => {
    e.preventDefault();
    const next = {
      ...settings,
      orgName: settings.orgName.trim() || DEFAULT_SETTINGS.orgName,
      systemName: settings.systemName.trim() || DEFAULT_SETTINGS.systemName,
      address: settings.address.trim(),
      contact: settings.contact.trim(),
      reviewWarnDays: Math.min(365, Math.max(1, Number(settings.reviewWarnDays) || 30)),
      autoBackupDays: Math.min(30, Math.max(0, Number(settings.autoBackupDays) || 0)),
    };
    setSettings(next);
    const platformChanged = ["orgName", "systemName", "address", "contact"].some((k) => next[k] !== db.settings[k]);
    const entries = [
      log("SETTINGS_UPDATE", "ตั้งค่าระบบ", `แจ้งเตือนล่วงหน้า ${next.reviewWarnDays} วัน · สำรองอัตโนมัติทุก ${next.autoBackupDays || "-"} วัน`),
      platformChanged ? log("PLATFORM_UPDATE", next.orgName, next.systemName) : null,
    ];
    commit((d) => addLogs({ ...d, settings: next }, entries));
    remote(() => api.settings.update(next));
    notify("บันทึกการตั้งค่าสำเร็จ");
  };

  const downloadBackup = async () => {
    setBusy(true);
    try {
      const backup = await buildBackupFile(db);
      saveBlob(new Blob([JSON.stringify(backup)], { type: "application/json" }), `fdms-backup-${todayISO()}.json`);
      const entry = log("BACKUP", "ไฟล์สำรองข้อมูล (.json)", `${backup.files.length} ไฟล์เอกสาร`);
      commit((d) => addLogs(d, entry));
      notify("สร้างไฟล์สำรองข้อมูลสำเร็จ");
    } catch (err) {
      console.error(err);
      notify("สำรองข้อมูลไม่สำเร็จ", "danger");
    }
    setBusy(false);
  };

  const snapshotNow = () => {
    if (createAutoBackup(db, { force: true })) {
      setAutoBackups(readAutoBackups());
      const entry = log("BACKUP", "จุดสำรองในเบราว์เซอร์");
      commit((d) => addLogs(d, entry));
      notify("สร้างจุดสำรองข้อมูลสำเร็จ");
    } else {
      notify("สร้างจุดสำรองไม่สำเร็จ (พื้นที่จัดเก็บอาจเต็ม)", "danger");
    }
  };

  const pickRestoreFile = async (file) => {
    if (!file) return;
    if (USE_API) {
      notify("เชื่อมต่อฐานข้อมูลอยู่: การกู้คืนต้องให้เจ้าของโปรเจกต์ทำที่ Supabase (Backups) ไม่สามารถทำจากหน้านี้ได้", "danger");
      return;
    }
    try {
      const data = JSON.parse(await file.text());
      const restored = data?.app === "FDMS" ? upgradeDb(data.db) : null;
      if (!restored) throw new Error("invalid");
      setPendingRestore({ source: file.name, db: restored, files: data.files ?? [] });
    } catch {
      notify("ไฟล์สำรองข้อมูลไม่ถูกต้อง", "danger");
    }
    if (restoreInput.current) restoreInput.current.value = "";
  };

  const confirmRestore = async () => {
    const { source, db: restored, files } = pendingRestore;
    setPendingRestore(null);
    setBusy(true);
    try {
      if (files) {
        await fileStore.clear();
        for (const f of files) await fileStore.put(f.key, await dataUrlToBlob(f.dataUrl));
      }
      const entry = log("RESTORE", source, files ? `${files.length} ไฟล์เอกสาร` : "เฉพาะข้อมูล (ไม่รวมไฟล์)");
      commit(() => addLogs(restored, entry));
      setSettings(restored.settings);
      notify("กู้คืนข้อมูลสำเร็จ");
    } catch (err) {
      console.error(err);
      notify("กู้คืนข้อมูลไม่สำเร็จ", "danger");
    }
    setBusy(false);
  };

  return (
    <>
      <PageHeader icon="bi-gear" title="ตั้งค่าและสำรองข้อมูล" subtitle="ตั้งค่าการแจ้งเตือนกำหนดตรวจทาน และการสำรอง/กู้คืนฐานข้อมูล" />
      <div className="row g-3">
        <div className="col-lg-5">
          <form className="card shadow-sm border-0 h-100" onSubmit={saveSettings}>
            <div className="card-header bg-white fw-semibold">
              <i className="bi bi-building me-2" />
              ข้อมูลแพลตฟอร์ม การแจ้งเตือน และการสำรองอัตโนมัติ
            </div>
            <div className="card-body">
              {[
                ["orgName", "ชื่อองค์กร / โรงงาน"],
                ["systemName", "ชื่อระบบ (แสดงบนหน้าเข้าสู่ระบบและแถบด้านบน)"],
                ["address", "ที่อยู่"],
                ["contact", "ข้อมูลติดต่อผู้ดูแลระบบ"],
              ].map(([key, label]) => (
                <div key={key} className="mb-3">
                  <label className="form-label small">{label}</label>
                  <input className="form-control" value={settings[key] ?? ""} onChange={(e) => setSettings({ ...settings, [key]: e.target.value })} />
                </div>
              ))}
              <hr />
              <label className="form-label small">แจ้งเตือนเอกสารล่วงหน้าก่อนถึงกำหนดตรวจทาน (วัน)</label>
              <input
                type="number"
                min={1}
                max={365}
                className="form-control mb-3"
                value={settings.reviewWarnDays}
                onChange={(e) => setSettings({ ...settings, reviewWarnDays: e.target.value })}
              />
              <label className="form-label small">สำรองข้อมูลอัตโนมัติทุกกี่วัน (0 = ปิด)</label>
              <input
                type="number"
                min={0}
                max={30}
                className="form-control"
                value={settings.autoBackupDays}
                onChange={(e) => setSettings({ ...settings, autoBackupDays: e.target.value })}
              />
              <div className="form-text">ระบบจะสร้างจุดสำรองอัตโนมัติเมื่อมีผู้ใช้เข้าสู่ระบบ และครบระยะเวลาที่กำหนด (เก็บล่าสุด {MAX_AUTO_BACKUPS} จุด)</div>
            </div>
            <div className="card-footer bg-white text-end">
              <button type="submit" className="btn btn-dark">
                บันทึกการตั้งค่า
              </button>
            </div>
          </form>
        </div>

        <div className="col-lg-7">
          <div className="card shadow-sm border-0 mb-3">
            <div className="card-header bg-white fw-semibold">
              <i className="bi bi-database-down me-2" />
              สำรองและกู้คืนข้อมูล (Backup &amp; Recovery)
            </div>
            <div className="card-body">
              <p className="small text-secondary">
                ไฟล์สำรอง (.json) ประกอบด้วยข้อมูลผู้ใช้ บทบาท สิทธิ์ หมวดหมู่ เอกสาร ไฟล์ทุกเวอร์ชัน ประวัติการใช้งาน และการแจ้งเตือน
              </p>
              <div className="d-flex flex-wrap gap-2">
                <button type="button" className="btn btn-primary" disabled={busy} onClick={downloadBackup}>
                  <i className="bi bi-download me-1" />
                  ดาวน์โหลดไฟล์สำรองข้อมูล
                </button>
                <button
                  type="button"
                  className="btn btn-outline-danger"
                  disabled={busy || USE_API}
                  title={USE_API ? "เชื่อมต่อฐานข้อมูลอยู่: กู้คืนได้เฉพาะเจ้าของโปรเจกต์ที่ Supabase" : undefined}
                  onClick={() => restoreInput.current?.click()}
                >
                  <i className="bi bi-upload me-1" />
                  กู้คืนจากไฟล์สำรอง
                </button>
                <input ref={restoreInput} type="file" accept=".json,application/json" className="d-none" onChange={(e) => pickRestoreFile(e.target.files[0])} />
              </div>
            </div>
          </div>

          <div className="card shadow-sm border-0">
            <div className="card-header bg-white fw-semibold d-flex justify-content-between align-items-center">
              <span>
                <i className="bi bi-clock-history me-2" />
                จุดสำรองข้อมูลอัตโนมัติ
              </span>
              <button type="button" className="btn btn-sm btn-outline-secondary" onClick={snapshotNow}>
                สร้างจุดสำรองตอนนี้
              </button>
            </div>
            <ul className="list-group list-group-flush">
              {autoBackups.length === 0 && <li className="list-group-item small text-secondary">ยังไม่มีจุดสำรองข้อมูล</li>}
              {autoBackups.map((b) => (
                <li key={b.id} className="list-group-item d-flex justify-content-between align-items-center gap-2">
                  <span className="small">
                    {formatDateTime(b.createdAt)}
                    <span className="text-secondary">
                      {" "}
                      · เอกสาร {b.db.documents.length} รายการ · ผู้ใช้ {b.db.users.length} คน
                    </span>
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-danger"
                    disabled={USE_API}
                    title={USE_API ? "เชื่อมต่อฐานข้อมูลอยู่: กู้คืนได้เฉพาะเจ้าของโปรเจกต์ที่ Supabase" : undefined}
                    onClick={() => {
                      const restored = upgradeDb(b.db);
                      if (restored) setPendingRestore({ source: `จุดสำรอง ${formatDateTime(b.createdAt)}`, db: restored, files: null });
                      else notify("จุดสำรองนี้ไม่สามารถกู้คืนได้", "danger");
                    }}
                  >
                    กู้คืน
                  </button>
                </li>
              ))}
            </ul>
            <div className="card-footer bg-white small text-secondary">จุดสำรองอัตโนมัติเก็บเฉพาะข้อมูล (ไฟล์เอกสารยังคงอยู่ในที่เก็บไฟล์เดิม)</div>
          </div>
        </div>
      </div>

      {pendingRestore && (
        <ConfirmModal
          title="ยืนยันการกู้คืนข้อมูล"
          message={
            <>
              ข้อมูลปัจจุบันทั้งหมดจะถูกแทนที่ด้วยข้อมูลจาก <strong>{pendingRestore.source}</strong>
              <ul className="small mt-2 mb-0">
                <li>เอกสาร {pendingRestore.db.documents.length} รายการ</li>
                <li>ผู้ใช้งาน {pendingRestore.db.users.length} คน</li>
                <li>ประวัติการใช้งาน {pendingRestore.db.activityLogs.length} รายการ</li>
                {pendingRestore.files && <li>ไฟล์เอกสาร {pendingRestore.files.length} ไฟล์</li>}
              </ul>
            </>
          }
          confirmLabel="กู้คืนข้อมูล"
          onConfirm={confirmRestore}
          onClose={() => setPendingRestore(null)}
        />
      )}
    </>
  );
}
