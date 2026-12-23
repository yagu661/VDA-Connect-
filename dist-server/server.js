// server.ts
import fs from "fs";
import "dotenv/config";
import express2 from "express";
import path from "path";
import { createServer as createViteServer } from "vite";

// server/createApp.ts
import express from "express";

// packages/business-logic/index.ts
function isSameSchoolScope(actorSchoolId, recordSchoolId) {
  if (!actorSchoolId || !recordSchoolId) return false;
  return actorSchoolId === recordSchoolId;
}
function canParentAccessStudent(params) {
  if (!isSameSchoolScope(params.parentSchoolId, params.studentSchoolId)) {
    return false;
  }
  return params.links.some(
    (link) => link.schoolId === params.parentSchoolId && link.parentId === params.parentId && link.studentId === params.studentId && link.verificationStatus === "school_approved"
  );
}
function canInitiateStudentPasswordReset(actorRole) {
  return actorRole === "parent";
}
function normalizeIndianMobile(raw) {
  const digits = raw.replace(/[\s\-()]/g, "");
  const match = digits.match(/^(?:\+?91)?([6-9]\d{9})$/);
  return match ? match[1] : null;
}
function toIndianE164(mobile10) {
  const normalized = normalizeIndianMobile(mobile10);
  if (!normalized) {
    throw new Error("Invalid 10-digit Indian mobile number.");
  }
  return `+91${normalized}`;
}
function maskIndianMobile(raw) {
  const normalized = normalizeIndianMobile(raw);
  if (!normalized) return "+91 \u2022\u2022\u2022\u2022\u2022 \u2022\u2022\u2022\u2022\u2022";
  return `+91 \u2022\u2022\u2022\u2022\u2022 \u2022${normalized.slice(-4)}`;
}
function generateStudentUsername(params) {
  const nameTokens = params.fullName.toLowerCase().replace(/[^a-z0-9\s]/g, " ").trim().split(/\s+/).filter(Boolean);
  const first = (nameTokens[0] || "student").slice(0, 14);
  const last = nameTokens.length > 1 ? nameTokens[nameTokens.length - 1].slice(0, 14) : "";
  const admissionTail = params.admissionId.toLowerCase().replace(/[^a-z0-9]/g, "").slice(-4) || "0000";
  const base = last ? `${first}.${last}.${admissionTail}` : `${first}.${admissionTail}`;
  if (!params.existingUsernames || !params.existingUsernames.has(base)) {
    return base;
  }
  let counter = 2;
  while (params.existingUsernames.has(`${base}.${counter}`)) {
    counter += 1;
  }
  return `${base}.${counter}`;
}
function canAssignRole(params) {
  if (params.actorRole === "super_admin") {
    return true;
  }
  if (params.actorRole !== "school_admin") {
    return false;
  }
  if (!isSameSchoolScope(params.actorSchoolId, params.targetSchoolId)) {
    return false;
  }
  return params.targetRole !== "super_admin";
}
function canManageAccount(params) {
  if (params.actorRole === "super_admin") {
    return true;
  }
  if (params.actorRole !== "school_admin") {
    return false;
  }
  if (!isSameSchoolScope(params.actorSchoolId, params.targetSchoolId)) {
    return false;
  }
  if (params.targetRole === "super_admin") {
    return false;
  }
  if (params.actorUid === params.targetUid) {
    return false;
  }
  return true;
}
function neutralizeCsvCell(value) {
  const trimmed = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
  if (/^[=+\-@\t\r]/.test(trimmed)) {
    return `'${trimmed}`;
  }
  return trimmed;
}

// packages/validation/index.ts
import { z } from "zod";
var ALL_USER_ROLES = [
  "super_admin",
  "school_admin",
  "teacher",
  "student",
  "parent",
  "accountant"
];
var indianMobileSchema = z.string().trim().regex(/^[6-9]\d{9}$/, "Enter a valid 10-digit Indian mobile number registered with the school.");
var timeHHMMSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use valid 24-hour HH:MM time format (00:00\u201323:59).");
var isoCalendarDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD date format.").refine((val) => {
  const [y, m, d] = val.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}, "Enter a valid calendar date.");
var parentMobileLookupSchema = z.object({
  schoolId: z.string().min(3, "School identifier is required."),
  mobileNumber: indianMobileSchema
});
var otpVerificationSchema = z.object({
  otpCode: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit verification code.")
});
var passwordCreationSchema = z.string().min(10, "Password must be at least 10 characters long.").regex(/[A-Z]/, "Include at least one uppercase letter.").regex(/[a-z]/, "Include at least one lowercase letter.").regex(/\d/, "Include at least one number.");
var notificationPreferencesSchema = z.object({
  pushEnabledPlanned: z.boolean(),
  greetingsEnabled: z.boolean(),
  examCountdownsEnabled: z.boolean(),
  homeworkRemindersEnabled: z.boolean(),
  attendanceUpdatesEnabled: z.boolean(),
  feeRemindersEnabled: z.boolean(),
  quietHoursEnabled: z.boolean(),
  quietHoursStart: timeHHMMSchema,
  quietHoursEnd: timeHHMMSchema,
  countdownIntervalsDays: z.array(z.number().int().positive().max(90)).max(6).default([30, 14, 7, 3, 1])
});
var schoolScopedQuerySchema = z.object({
  schoolId: z.string().min(3, "Every query must be scoped to a verified schoolId."),
  actorRole: z.enum(ALL_USER_ROLES)
});
var examCountdownConfigSchema = z.object({
  schoolId: z.string().min(3),
  examTitle: z.string().min(3),
  subjectName: z.string().min(2),
  examDateIso: isoCalendarDateSchema,
  isAdminVerified: z.boolean(),
  verifiedByRole: z.enum(["school_admin", "super_admin"]).optional()
}).refine(
  (data) => !data.isAdminVerified || Boolean(data.verifiedByRole),
  {
    message: "Verified exam schedules must record verifiedByRole (school_admin or super_admin).",
    path: ["verifiedByRole"]
  }
);
var attendanceEntrySchema = z.object({
  schoolId: z.string().min(3),
  classId: z.string().min(2),
  studentId: z.string().min(2),
  dateIso: isoCalendarDateSchema,
  status: z.enum(["present", "absent", "late", "excused"]),
  isCorrection: z.boolean().default(false),
  correctionReason: z.string().trim().max(300).optional()
}).refine(
  (data) => !data.isCorrection || Boolean(data.correctionReason && data.correctionReason.length > 0),
  {
    message: "Attendance corrections must include a non-empty correctionReason for audit history.",
    path: ["correctionReason"]
  }
);
var selfRegistrationRoleSchema = z.enum(["parent"]);
var SUPER_ADMIN_ASSIGNABLE_ROLES = [
  "super_admin",
  "school_admin",
  "teacher",
  "accountant"
];
var schoolIdSchema = z.string().trim().min(3, "School identifier is required.").max(64, "School identifier is too long.").regex(/^[a-z0-9][a-z0-9-]*$/, "Invalid school identifier format.");
var admissionIdSchema = z.string().trim().min(3, "Admission ID must be at least 3 characters.").max(40, "Admission ID is too long.").regex(/^[A-Za-z0-9/_-]+$/, "Admission ID may only contain letters, numbers, -, _, and /.");
var academicYearSchema = z.string().trim().regex(/^\d{4}-\d{2,4}$/, "Use academic year format such as 2026-27 or 2026-2027.");
var emailSchema = z.string().trim().toLowerCase().email("Enter a valid email address.").max(120, "Email address is too long.");
var usernameSchema = z.string().trim().toLowerCase().min(4, "Username must be at least 4 characters.").max(64, "Username is too long.").regex(/^[a-z0-9][a-z0-9._-]*$/, "Enter a valid student username.");
var parentRegistrationCompleteSchema = z.object({
  registrationToken: z.string().trim().min(20, "Verification token is required."),
  displayName: z.string().trim().min(2, "Enter your full name.").max(80, "Name is too long.").optional(),
  password: passwordCreationSchema,
  confirmPassword: z.string()
}).refine((d) => d.password === d.confirmPassword, {
  message: "Passwords do not match.",
  path: ["confirmPassword"]
});
var otpVerifyRequestSchema = z.object({
  challengeId: z.string().trim().min(10, "Challenge identifier is required."),
  otpCode: otpVerificationSchema.shape.otpCode
});
var parentLoginSchema = z.object({
  schoolId: schoolIdSchema,
  mobileNumber: indianMobileSchema,
  password: z.string().min(1, "Enter your password.").max(128)
});
var studentLoginSchema = z.object({
  schoolId: schoolIdSchema,
  username: usernameSchema,
  password: z.string().min(1, "Enter your password.").max(128)
});
var staffLoginSchema = z.object({
  schoolId: schoolIdSchema,
  email: emailSchema,
  password: z.string().min(1, "Enter your password.").max(128)
});
var forgotPasswordRequestSchema = z.object({
  schoolId: schoolIdSchema,
  mobileNumber: indianMobileSchema
});
var forgotPasswordResetSchema = z.object({
  registrationToken: z.string().trim().min(20, "Verification token is required."),
  newPassword: passwordCreationSchema,
  confirmPassword: z.string()
}).refine((d) => d.newPassword === d.confirmPassword, {
  message: "Passwords do not match.",
  path: ["confirmPassword"]
});
var bootstrapAdminSchema = z.object({
  schoolId: schoolIdSchema,
  displayName: z.string().trim().min(2, "Enter administrator name.").max(80),
  email: emailSchema,
  password: passwordCreationSchema,
  confirmPassword: z.string()
}).refine((d) => d.password === d.confirmPassword, {
  message: "Passwords do not match.",
  path: ["confirmPassword"]
});
var staffAccountCreateSchema = z.object({
  schoolId: schoolIdSchema,
  displayName: z.string().trim().min(2, "Enter staff member full name.").max(80),
  email: emailSchema,
  role: z.enum(SUPER_ADMIN_ASSIGNABLE_ROLES),
  employeeCode: z.string().trim().max(32).optional(),
  department: z.string().trim().max(64).optional(),
  initialPassword: passwordCreationSchema
});
var staffAccountUpdateSchema = z.object({
  role: z.enum(SUPER_ADMIN_ASSIGNABLE_ROLES).optional(),
  isActive: z.boolean().optional(),
  displayName: z.string().trim().min(2).max(80).optional(),
  department: z.string().trim().max(64).optional()
}).refine((d) => Object.keys(d).length > 0, {
  message: "Provide at least one account field to update."
});
var studentImportRowSchema = z.object({
  admissionId: admissionIdSchema,
  fullName: z.string().trim().min(2, "Student full name is required.").max(100),
  className: z.string().trim().min(1, "Class is required.").max(32),
  sectionName: z.string().trim().min(1, "Section is required.").max(16),
  rollNumber: z.coerce.number().int("Roll number must be a whole number.").positive("Roll number must be positive.").max(999, "Roll number must be below 1000."),
  parentMobile: indianMobileSchema,
  academicYear: academicYearSchema,
  schoolId: schoolIdSchema.optional(),
  parentName: z.string().trim().max(80).optional(),
  relationship: z.enum(["mother", "father", "guardian"]).optional()
});

// server/crypto.ts
import crypto from "crypto";
var SCRYPT_KEY_LEN = 64;
var SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
var EPHEMERAL_PHONE_SECRET = crypto.randomBytes(32);
var EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32);
function getPhoneIndexSecret() {
  const fromEnv = process.env.AUTH_PHONE_INDEX_SECRET?.trim();
  if (fromEnv && fromEnv.length >= 16) {
    return Buffer.from(fromEnv, "utf8");
  }
  return EPHEMERAL_PHONE_SECRET;
}
function getSessionSecret() {
  const fromEnv = process.env.AUTH_SESSION_SECRET?.trim();
  if (fromEnv && fromEnv.length >= 16) {
    return Buffer.from(fromEnv, "utf8");
  }
  return EPHEMERAL_SESSION_SECRET;
}
function hashSecret(secret) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(secret, salt, SCRYPT_KEY_LEN, SCRYPT_PARAMS);
  return {
    algorithm: "scrypt",
    saltHex: salt.toString("hex"),
    hashHex: derived.toString("hex")
  };
}
function verifySecret(secret, stored) {
  if (!secret || !stored?.saltHex || !stored?.hashHex) return false;
  try {
    const salt = Buffer.from(stored.saltHex, "hex");
    const expected = Buffer.from(stored.hashHex, "hex");
    const derived = crypto.scryptSync(secret, salt, expected.length, SCRYPT_PARAMS);
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}
function computeMobileBlindIndex(schoolId, mobileE164) {
  return crypto.createHmac("sha256", getPhoneIndexSecret()).update(`${schoolId}::${mobileE164}`).digest("hex");
}
function hashOpaqueToken(rawToken) {
  return crypto.createHmac("sha256", getSessionSecret()).update(rawToken).digest("hex");
}
function generateOpaqueToken(byteLength = 32) {
  return crypto.randomBytes(byteLength).toString("base64url");
}
function generateRandomId(prefix) {
  return `${prefix}-${crypto.randomBytes(8).toString("hex")}`;
}
function generateSixDigitOtp() {
  return String(crypto.randomInt(1e5, 1e6));
}
var UPPER_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
var LOWER_CHARS = "abcdefghijkmnopqrstuvwxyz";
var DIGIT_CHARS = "23456789";
var SYMBOL_CHARS = "@#$%&*";
var ALL_SAFE_CHARS = UPPER_CHARS + LOWER_CHARS + DIGIT_CHARS + SYMBOL_CHARS;
function pickChar(alphabet) {
  return alphabet[crypto.randomInt(0, alphabet.length)];
}
function generateSecureStudentPassword(length = 14) {
  const safeLength = Math.max(12, length);
  const chars = [
    pickChar(UPPER_CHARS),
    pickChar(LOWER_CHARS),
    pickChar(DIGIT_CHARS),
    pickChar(SYMBOL_CHARS)
  ];
  while (chars.length < safeLength) {
    chars.push(pickChar(ALL_SAFE_CHARS));
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}
var EPHEMERAL_OTP_DEST_KEY = crypto.randomBytes(32);
function getOtpDestinationKey() {
  const fromEnv = process.env.AUTH_OTP_ENCRYPTION_KEY?.trim();
  if (fromEnv && /^[0-9a-fA-F]{64}$/.test(fromEnv)) {
    return Buffer.from(fromEnv, "hex");
  }
  if (fromEnv && fromEnv.length >= 32) {
    return crypto.createHash("sha256").update(fromEnv, "utf8").digest();
  }
  return EPHEMERAL_OTP_DEST_KEY;
}
function buildOtpDestinationAad(schoolId, challengeId, purpose) {
  return Buffer.from(`${schoolId}::${challengeId}::${purpose}`, "utf8");
}
function encryptOtpDestination(params) {
  const key = getOtpDestinationKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(buildOtpDestinationAad(params.schoolId, params.challengeId, params.purpose));
  const ciphertext = Buffer.concat([
    cipher.update(params.mobileE164, "utf8"),
    cipher.final()
  ]);
  const tag = cipher.getAuthTag();
  return {
    algorithm: "aes-256-gcm",
    ivHex: iv.toString("hex"),
    tagHex: tag.toString("hex"),
    ciphertextHex: ciphertext.toString("hex")
  };
}
function decryptOtpDestination(params) {
  const { payload } = params;
  if (!payload || payload.algorithm !== "aes-256-gcm") return null;
  try {
    const key = getOtpDestinationKey();
    const iv = Buffer.from(payload.ivHex, "hex");
    const tag = Buffer.from(payload.tagHex, "hex");
    const ciphertext = Buffer.from(payload.ciphertextHex, "hex");
    if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) return null;
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(buildOtpDestinationAad(params.schoolId, params.challengeId, params.purpose));
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    return plaintext;
  } catch {
    return null;
  }
}
function isUsingEphemeralAuthSecrets() {
  return !process.env.AUTH_PHONE_INDEX_SECRET?.trim() || !process.env.AUTH_SESSION_SECRET?.trim() || !process.env.AUTH_OTP_ENCRYPTION_KEY?.trim();
}

// packages/design-tokens/index.ts
var SCHOOL_IDENTITY = {
  productName: "VDA Connect",
  schoolName: "Vaishno Devi Academy High School",
  shortSchoolName: "Vaishno Devi Academy",
  location: "Krishnapur, West Bengal, India",
  motto: "Learn \u2022 Grow \u2022 Shine",
  demoSchoolId: "vda-krishnapur-demo",
  disclaimer: "Unofficial demonstration preview using synthetic records only. Not officially endorsed, owned, or operated by Vaishno Devi Academy High School.",
  assets: {
    emblemOriginal: "/assets/branding/vda-emblem-original.png",
    emblem512: "/assets/branding/vda-emblem-512.png",
    emblem192: "/assets/branding/vda-emblem-192.png",
    emblem128: "/assets/branding/vda-emblem-128.png",
    emblem64: "/assets/branding/vda-emblem-64.png"
  }
};

// packages/synthetic-data/index.ts
var DEMO_SCHOOL = {
  id: SCHOOL_IDENTITY.demoSchoolId,
  name: SCHOOL_IDENTITY.schoolName,
  shortName: SCHOOL_IDENTITY.shortSchoolName,
  motto: SCHOOL_IDENTITY.motto,
  location: SCHOOL_IDENTITY.location,
  emblemAssetPath: SCHOOL_IDENTITY.assets.emblem192,
  isDemoInstance: true,
  academicYearLabel: "2026\u201327 (Demo Preview)",
  timezone: "Asia/Kolkata"
};
var DEMO_STUDENTS = [
  {
    id: "stu-demo-01",
    schoolId: DEMO_SCHOOL.id,
    userId: "usr-stu-01",
    admissionCode: "DEMO-2026-0142",
    username: "aarav.sen.0142",
    displayName: "Aarav Sen",
    firstName: "Aarav",
    classId: "cls-8a",
    className: "Class VIII",
    sectionName: "Section A",
    rollNumber: 14,
    houseName: "Vivekananda House",
    attendanceRatePercent: 94.2,
    presentDays: 113,
    totalSchoolDays: 120,
    credentialPreviewHint: {
      issuedBySchool: true,
      studentCanResetPassword: false,
      lastResetLabel: "Synthetic preview only"
    },
    isSyntheticDemo: true
  },
  {
    id: "stu-demo-02",
    schoolId: DEMO_SCHOOL.id,
    userId: "usr-stu-02",
    admissionCode: "DEMO-2026-0289",
    username: "ananya.sen.0289",
    displayName: "Ananya Sen",
    firstName: "Ananya",
    classId: "cls-5b",
    className: "Class V",
    sectionName: "Section B",
    rollNumber: 6,
    houseName: "Tagore House",
    attendanceRatePercent: 96.7,
    presentDays: 116,
    totalSchoolDays: 120,
    credentialPreviewHint: {
      issuedBySchool: true,
      studentCanResetPassword: false,
      lastResetLabel: "Synthetic preview only"
    },
    isSyntheticDemo: true
  }
];
var DEMO_PARENT = {
  id: "par-demo-01",
  schoolId: DEMO_SCHOOL.id,
  userId: "usr-par-01",
  displayName: "Debashish Sen",
  firstName: "Debashish",
  registeredMobileMasked: "+91 \u2022\u2022\u2022\u2022\u2022 \u20224321 (Demo)",
  mobileVerified: true,
  linkedStudentIds: ["stu-demo-01", "stu-demo-02"],
  isSyntheticDemo: true
};
var DEMO_PARENT_LINKS = [
  {
    id: "lnk-01",
    schoolId: DEMO_SCHOOL.id,
    parentId: DEMO_PARENT.id,
    studentId: "stu-demo-01",
    relationship: "father",
    verificationStatus: "school_approved",
    approvedAt: "2026-04-02"
  },
  {
    id: "lnk-02",
    schoolId: DEMO_SCHOOL.id,
    parentId: DEMO_PARENT.id,
    studentId: "stu-demo-02",
    relationship: "father",
    verificationStatus: "school_approved",
    approvedAt: "2026-04-02"
  }
];
var DEMO_TEACHER = {
  id: "tch-demo-01",
  schoolId: DEMO_SCHOOL.id,
  userId: "usr-tch-01",
  displayName: "Rituparna Ghosh",
  firstName: "Rituparna",
  employeeCode: "DEMO-FAC-018",
  primaryDepartment: "Mathematics",
  assignedClasses: [
    {
      classId: "cls-8a",
      className: "Class VIII",
      sectionName: "Section A",
      subjectName: "Mathematics",
      studentCount: 38
    },
    {
      classId: "cls-8b",
      className: "Class VIII",
      sectionName: "Section B",
      subjectName: "Mathematics",
      studentCount: 36
    },
    {
      classId: "cls-9a",
      className: "Class IX",
      sectionName: "Section A",
      subjectName: "Additional Mathematics",
      studentCount: 32
    }
  ],
  isSyntheticDemo: true
};
var DEMO_TIMETABLE = [
  {
    id: "tt-1",
    schoolId: DEMO_SCHOOL.id,
    classId: "cls-8a",
    dayOfWeek: "Tue",
    periodNumber: 1,
    startTime: "08:15",
    endTime: "08:55",
    subjectName: "Mathematics",
    teacherName: "Rituparna Ghosh",
    roomLabel: "Room 204"
  },
  {
    id: "tt-2",
    schoolId: DEMO_SCHOOL.id,
    classId: "cls-8a",
    dayOfWeek: "Tue",
    periodNumber: 2,
    startTime: "08:55",
    endTime: "09:35",
    subjectName: "English Literature",
    teacherName: "Sandeep Mukherjee",
    roomLabel: "Room 204"
  },
  {
    id: "tt-3",
    schoolId: DEMO_SCHOOL.id,
    classId: "cls-8a",
    dayOfWeek: "Tue",
    periodNumber: 3,
    startTime: "09:50",
    endTime: "10:30",
    subjectName: "Physical Science",
    teacherName: "Nandini Bose",
    roomLabel: "Science Lab 1"
  },
  {
    id: "tt-4",
    schoolId: DEMO_SCHOOL.id,
    classId: "cls-8a",
    dayOfWeek: "Tue",
    periodNumber: 4,
    startTime: "10:30",
    endTime: "11:10",
    subjectName: "Bengali",
    teacherName: "Kaushik Das",
    roomLabel: "Room 204"
  }
];
var DEMO_HOMEWORK = [
  {
    id: "hw-1",
    schoolId: DEMO_SCHOOL.id,
    classId: "cls-8a",
    studentId: "stu-demo-01",
    subjectName: "Mathematics",
    title: "Linear Equations \u2014 Exercise 4.2",
    instructions: "Complete questions 1 through 8 in your practice notebook.",
    dueDateIso: "2026-12-23",
    dueLabel: "Due tomorrow",
    status: "pending",
    assignedByTeacher: "Rituparna Ghosh"
  },
  {
    id: "hw-2",
    schoolId: DEMO_SCHOOL.id,
    classId: "cls-8a",
    studentId: "stu-demo-01",
    subjectName: "Physical Science",
    title: "Refraction Ray Diagram Sheet",
    instructions: "Draw labelled concave and convex lens diagrams.",
    dueDateIso: "2026-12-25",
    dueLabel: "Due in 3 days",
    status: "pending",
    assignedByTeacher: "Nandini Bose"
  },
  {
    id: "hw-3",
    schoolId: DEMO_SCHOOL.id,
    classId: "cls-8a",
    studentId: "stu-demo-01",
    subjectName: "English Literature",
    title: "Character Reflection Paragraph",
    instructions: "Summarize the turning point in Chapter 6 in 120 words.",
    dueDateIso: "2026-12-21",
    dueLabel: "Submitted",
    status: "submitted",
    assignedByTeacher: "Sandeep Mukherjee"
  },
  {
    id: "hw-4",
    schoolId: DEMO_SCHOOL.id,
    classId: "cls-5b",
    studentId: "stu-demo-02",
    subjectName: "Environmental Studies",
    title: "Local Plant Observation Log",
    instructions: "Sketch two leaves and note their venation patterns.",
    dueDateIso: "2026-12-24",
    dueLabel: "Due in 2 days",
    status: "pending",
    assignedByTeacher: "Moumita Pal"
  }
];
var DEMO_EXAMS_PREVIEW = [
  {
    id: "ex-1",
    schoolId: DEMO_SCHOOL.id,
    examTitle: "Sample Winter Assessment (Fictional)",
    subjectName: "Mathematics",
    className: "Class VIII",
    examDateIso: "2026-12-29",
    startTimeLabel: "09:30 AM",
    durationMinutes: 120,
    isAdminVerified: true,
    verifiedByRole: "school_admin"
  },
  {
    id: "ex-2",
    schoolId: DEMO_SCHOOL.id,
    examTitle: "Sample Winter Assessment (Fictional)",
    subjectName: "Physical Science",
    className: "Class VIII",
    examDateIso: "2027-01-05",
    startTimeLabel: "09:30 AM",
    durationMinutes: 120,
    isAdminVerified: true,
    verifiedByRole: "school_admin"
  },
  {
    id: "ex-3",
    schoolId: DEMO_SCHOOL.id,
    examTitle: "Unverified Draft Schedule (Blocked)",
    subjectName: "History",
    className: "Class VIII",
    examDateIso: "2027-01-08",
    startTimeLabel: "09:30 AM",
    durationMinutes: 90,
    isAdminVerified: false
  }
];
var DEMO_NOTICES = [
  {
    id: "not-1",
    schoolId: DEMO_SCHOOL.id,
    title: "Sample Notice: Science Exhibition Registration",
    summary: "Synthetic demonstration notice showing how school-wide event announcements will appear in Phase 3.",
    category: "event",
    publishedDateIso: "2026-12-20",
    audience: ["student", "parent", "teacher"],
    isPinned: true
  },
  {
    id: "not-2",
    schoolId: DEMO_SCHOOL.id,
    title: "Sample Notice: Library Return Schedule",
    summary: "All demonstration class sections return borrowed reference books before winter break.",
    category: "academic",
    publishedDateIso: "2026-12-18",
    audience: ["student", "parent", "teacher"]
  },
  {
    id: "not-3",
    schoolId: DEMO_SCHOOL.id,
    title: "Sample Notice: Parent-Teacher Interaction Slot",
    summary: "Preview layout for booking verified parent-teacher discussion windows in Phase 5.",
    category: "administrative",
    publishedDateIso: "2026-12-16",
    audience: ["parent", "teacher", "school_admin"]
  }
];
var DEMO_FEE_SUMMARIES = {
  "stu-demo-01": {
    schoolId: DEMO_SCHOOL.id,
    studentId: "stu-demo-01",
    termLabel: "Term 3 (Preview Only)",
    totalDueInr: 14500,
    paidInr: 1e4,
    outstandingInr: 4500,
    nextDueDateLabel: "10 Jan 2027 (Sample)",
    isPaymentProcessingEnabled: false,
    lastReceiptCode: "DEMO-RCPT-2026-041"
  },
  "stu-demo-02": {
    schoolId: DEMO_SCHOOL.id,
    studentId: "stu-demo-02",
    termLabel: "Term 3 (Preview Only)",
    totalDueInr: 12e3,
    paidInr: 12e3,
    outstandingInr: 0,
    nextDueDateLabel: "Settled (Sample)",
    isPaymentProcessingEnabled: false,
    lastReceiptCode: "DEMO-RCPT-2026-039"
  }
};
var DEMO_NOTIFICATIONS = [
  {
    id: "ntf-1",
    schoolId: DEMO_SCHOOL.id,
    recipientUserId: "usr-stu-01",
    recipientRole: "student",
    category: "greeting",
    title: "Good morning, Aarav",
    body: "Hope you have a wonderful school day! You have 2 homework tasks waiting.",
    createdAtIso: "2026-12-22T07:15:00+05:30",
    timeLabel: "Today \xB7 7:15 AM",
    isRead: false,
    destinationRoute: "/student/homework",
    relatedStudentId: "stu-demo-01",
    isSyntheticDemo: true
  },
  {
    id: "ntf-2",
    schoolId: DEMO_SCHOOL.id,
    recipientUserId: "usr-stu-01",
    recipientRole: "student",
    category: "exam_countdown",
    title: "7 days until Mathematics",
    body: "Hey Aarav! Your Sample Winter Assessment (Mathematics) is just 7 days away. Start revising and give your best!",
    createdAtIso: "2026-12-22T08:00:00+05:30",
    timeLabel: "Today \xB7 8:00 AM",
    isRead: false,
    destinationRoute: "/student/exams",
    relatedStudentId: "stu-demo-01",
    isExamCountdownVerified: true,
    isSyntheticDemo: true
  },
  {
    id: "ntf-3",
    schoolId: DEMO_SCHOOL.id,
    recipientUserId: "usr-par-01",
    recipientRole: "parent",
    category: "attendance",
    title: "Attendance recorded \u2014 Ananya Sen",
    body: "Synthetic preview: Ananya was marked present for Class V, Section B morning roll call.",
    createdAtIso: "2026-12-22T08:25:00+05:30",
    timeLabel: "Today \xB7 8:25 AM",
    isRead: false,
    destinationRoute: "/parent/children/stu-demo-02",
    relatedStudentId: "stu-demo-02",
    isSyntheticDemo: true
  },
  {
    id: "ntf-4",
    schoolId: DEMO_SCHOOL.id,
    recipientUserId: "usr-par-01",
    recipientRole: "parent",
    category: "fee_reminder",
    title: "Term 3 fee preview reminder",
    body: "Illustrative preview: Online payment processing is deferred to Phase 5 and verified server-side.",
    createdAtIso: "2026-12-21T18:10:00+05:30",
    timeLabel: "Yesterday \xB7 6:10 PM",
    isRead: true,
    destinationRoute: "/parent/fees",
    relatedStudentId: "stu-demo-01",
    isSyntheticDemo: true
  },
  {
    id: "ntf-5",
    schoolId: DEMO_SCHOOL.id,
    recipientUserId: "usr-tch-01",
    recipientRole: "teacher",
    category: "timetable",
    title: "Room swap notice (Sample)",
    body: "Class VIII Section A Physical Science lab moved to Science Lab 1 for period 3.",
    createdAtIso: "2026-12-21T16:40:00+05:30",
    timeLabel: "Yesterday \xB7 4:40 PM",
    isRead: true,
    destinationRoute: "/teacher/timetable",
    isSyntheticDemo: true
  },
  {
    id: "ntf-6",
    schoolId: DEMO_SCHOOL.id,
    recipientUserId: "usr-stu-01",
    recipientRole: "student",
    category: "homework",
    title: "Linear Equations due tomorrow",
    body: "Hey Aarav! Exercise 4.2 (questions 1\u20138) is scheduled for tomorrow morning.",
    createdAtIso: "2026-12-21T15:30:00+05:30",
    timeLabel: "Yesterday \xB7 3:30 PM",
    isRead: true,
    destinationRoute: "/student/homework",
    relatedStudentId: "stu-demo-01",
    isSyntheticDemo: true
  }
];
var DEMO_AUDIT_LOGS = [
  {
    id: "aud-1",
    schoolId: DEMO_SCHOOL.id,
    actorRole: "school_admin",
    actorName: "Subhasis Roy (Demo)",
    action: "Verified exam date",
    entityType: "exam_schedule",
    timestampLabel: "22 Dec \xB7 09:12",
    summary: "Marked Sample Mathematics Assessment date as administrator-verified."
  },
  {
    id: "aud-2",
    schoolId: DEMO_SCHOOL.id,
    actorRole: "school_admin",
    actorName: "Subhasis Roy (Demo)",
    action: "Approved parent link",
    entityType: "parent_link",
    timestampLabel: "21 Dec \xB7 14:40",
    summary: "Linked fictional parent account to two verified student records."
  },
  {
    id: "aud-3",
    schoolId: DEMO_SCHOOL.id,
    actorRole: "accountant",
    actorName: "Prabir Sen (Demo)",
    action: "Drafted fee schedule",
    entityType: "fees",
    timestampLabel: "20 Dec \xB7 11:05",
    summary: "Prepared Term 3 illustrative breakdown (payments disabled in Phase 1)."
  }
];

// server/authStore.ts
var DEMO_SYNTHETIC_PARENT_MOBILE = "9000004321";
var DEMO_SECONDARY_SCHOOL_ID = "northstar-academy-demo";
function deriveFirstName(fullName) {
  const parts = fullName.trim().split(/\s+/);
  return parts[0] || fullName.trim();
}
function createSeededAuthStore(options) {
  const seedDemo = options?.seedSyntheticDemo ?? true;
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const store = {
    schools: /* @__PURE__ */ new Map(),
    users: /* @__PURE__ */ new Map(),
    students: /* @__PURE__ */ new Map(),
    parentChildLinks: /* @__PURE__ */ new Map(),
    studentCredentialMeta: /* @__PURE__ */ new Map(),
    challenges: /* @__PURE__ */ new Map(),
    registrationTokens: /* @__PURE__ */ new Map(),
    sessions: /* @__PURE__ */ new Map(),
    importBatches: /* @__PURE__ */ new Map(),
    auditLogs: [],
    rateLimits: /* @__PURE__ */ new Map(),
    failedLogins: /* @__PURE__ */ new Map(),
    claimedBootstrapSchools: /* @__PURE__ */ new Set()
  };
  if (seedDemo) {
    store.schools.set(DEMO_SCHOOL.id, {
      id: DEMO_SCHOOL.id,
      name: DEMO_SCHOOL.name,
      shortName: DEMO_SCHOOL.shortName,
      academicYear: "2026-27",
      isDemoInstance: true
    });
    store.schools.set(DEMO_SECONDARY_SCHOOL_ID, {
      id: DEMO_SECONDARY_SCHOOL_ID,
      name: "Northstar Academy (Second Tenant Demo)",
      shortName: "Northstar Academy",
      academicYear: "2026-27",
      isDemoInstance: true
    });
    const demoMobile10 = normalizeIndianMobile(DEMO_SYNTHETIC_PARENT_MOBILE);
    const demoMobileHash = computeMobileBlindIndex(DEMO_SCHOOL.id, toIndianE164(demoMobile10));
    const demoMobileMasked = maskIndianMobile(demoMobile10);
    for (const stu of DEMO_STUDENTS) {
      store.students.set(stu.id, {
        studentId: stu.id,
        schoolId: DEMO_SCHOOL.id,
        userId: void 0,
        // Provisioned upon parent registration/admin activation
        admissionCode: stu.admissionCode,
        username: stu.username,
        displayName: stu.displayName,
        firstName: stu.firstName,
        classId: stu.classId,
        className: stu.className,
        sectionName: stu.sectionName,
        rollNumber: stu.rollNumber,
        academicYear: "2026-27",
        parentMobileBlindIndex: demoMobileHash,
        parentMobileMasked: demoMobileMasked,
        parentName: "Debashish Sen (Synthetic Demo)",
        relationship: "father",
        isSyntheticDemo: true,
        createdAtIso: nowIso
      });
    }
    const otherMobileHash = computeMobileBlindIndex(
      DEMO_SECONDARY_SCHOOL_ID,
      toIndianE164("9000008877")
    );
    store.students.set("stu-northstar-01", {
      studentId: "stu-northstar-01",
      schoolId: DEMO_SECONDARY_SCHOOL_ID,
      admissionCode: "NSA-2026-0011",
      username: "riya.das.0011",
      displayName: "Riya Das (Demo)",
      firstName: "Riya",
      classId: "cls-7a",
      className: "Class VII",
      sectionName: "Section A",
      rollNumber: 3,
      academicYear: "2026-27",
      parentMobileBlindIndex: otherMobileHash,
      parentMobileMasked: maskIndianMobile("9000008877"),
      parentName: "Suman Das (Synthetic Demo)",
      relationship: "mother",
      isSyntheticDemo: true,
      createdAtIso: nowIso
    });
    store.auditLogs.push({
      id: generateRandomId("aud"),
      schoolId: DEMO_SCHOOL.id,
      actorRole: "super_admin",
      actorName: "System Seed (Synthetic Demo)",
      action: "Initialized synthetic admission roster",
      entityType: "auth",
      timestampLabel: "Demo seed",
      summary: "Loaded 2 fictional student admission records for Phase 2A parent OTP registration testing (no live credentials stored)."
    });
  }
  const envAdminPass = process.env.VDA_ADMIN_BOOTSTRAP_PASSWORD?.trim();
  if (envAdminPass && envAdminPass.length >= 10 && store.schools.has(DEMO_SCHOOL.id)) {
    const adminUid = "usr-env-admin-vda";
    store.users.set(adminUid, {
      uid: adminUid,
      schoolId: DEMO_SCHOOL.id,
      role: "school_admin",
      displayName: "School Administrator",
      firstName: deriveFirstName("School Administrator"),
      email: "admin@vda-demo.invalid",
      passwordHash: hashSecret(envAdminPass),
      isActive: true,
      tokenVersion: 1,
      isSyntheticDemo: true,
      createdAtIso: nowIso,
      updatedAtIso: nowIso
    });
    store.claimedBootstrapSchools.add(DEMO_SCHOOL.id);
  }
  return store;
}

// server/authService.ts
var OTP_TTL_MS = 5 * 60 * 1e3;
var OTP_RESEND_COOLDOWN_MS = 60 * 1e3;
var OTP_MAX_ATTEMPTS = 5;
var OTP_MAX_RESENDS = 3;
var REGISTRATION_TOKEN_TTL_MS = 10 * 60 * 1e3;
var SESSION_TTL_MS = 8 * 60 * 60 * 1e3;
var LOGIN_MAX_FAILED = 5;
var LOGIN_LOCKOUT_MS = 15 * 60 * 1e3;
var RATE_LIMIT_WINDOW_MS = 15 * 60 * 1e3;
var RATE_LIMIT_MAX_PER_WINDOW = 10;
var GENERIC_OTP_INIT_MESSAGE = "If this mobile number is registered in the school\u2019s official records, a verification code step has been initiated.";
var GENERIC_LOGIN_ERROR = "Invalid credentials or inactive account.";
var AuthServiceError = class extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
};
function deriveFirstName2(fullName) {
  return fullName.trim().split(/\s+/)[0] || fullName.trim();
}
function deriveClassId(className, sectionName) {
  const cls = className.toLowerCase().replace(/^class\s+/i, "").replace(/[^a-z0-9]/g, "");
  const sec = sectionName.toLowerCase().replace(/^section\s+/i, "").replace(/[^a-z0-9]/g, "");
  return `cls-${cls}${sec}`;
}
function formatShortTimestamp(ms) {
  return new Date(ms).toISOString().replace("T", " \xB7 ").slice(0, 19);
}
var AuthService = class {
  constructor(options) {
    this.store = options.store ?? createSeededAuthStore();
    this.smsProvider = options.smsProvider;
    this.now = options.clock ?? (() => Date.now());
  }
  appendAuditLog(entry) {
    const log = {
      ...entry,
      id: generateRandomId("aud"),
      timestampLabel: formatShortTimestamp(this.now())
    };
    this.store.auditLogs.unshift(log);
    return log;
  }
  checkRateLimit(bucketKey, limit = RATE_LIMIT_MAX_PER_WINDOW) {
    const nowMs = this.now();
    const existing = this.store.rateLimits.get(bucketKey);
    if (!existing || nowMs - existing.windowStartMs > RATE_LIMIT_WINDOW_MS) {
      this.store.rateLimits.set(bucketKey, { count: 1, windowStartMs: nowMs });
      return;
    }
    if (existing.count >= limit) {
      throw new AuthServiceError(
        429,
        "RATE_LIMITED",
        "Too many attempts. Please wait a few minutes before trying again."
      );
    }
    existing.count += 1;
  }
  toSessionUser(account) {
    const linkedStudentIds = account.role === "parent" ? Array.from(this.store.parentChildLinks.values()).filter(
      (l) => l.schoolId === account.schoolId && l.parentUid === account.uid && l.verificationStatus === "school_approved"
    ).map((l) => l.studentId) : void 0;
    return {
      uid: account.uid,
      schoolId: account.schoolId,
      role: account.role,
      displayName: account.displayName,
      firstName: account.firstName,
      email: account.email,
      username: account.username,
      mobileMasked: account.mobileMasked,
      isActive: account.isActive,
      isSyntheticDemo: account.isSyntheticDemo,
      studentId: account.studentId,
      linkedStudentIds
    };
  }
  issueSession(account) {
    const rawToken = generateOpaqueToken(32);
    const tokenHash = hashOpaqueToken(rawToken);
    const nowMs = this.now();
    this.store.sessions.set(tokenHash, {
      tokenHash,
      uid: account.uid,
      schoolId: account.schoolId,
      role: account.role,
      tokenVersion: account.tokenVersion,
      expiresAtMs: nowMs + SESSION_TTL_MS,
      createdAtMs: nowMs
    });
    return rawToken;
  }
  /** Returns public, non-PII configuration status for the UI (no secrets exposed). */
  getPublicStatus(schoolId) {
    const schools = Array.from(this.store.schools.values()).map((s) => ({
      id: s.id,
      name: s.name,
      shortName: s.shortName,
      academicYear: s.academicYear,
      isDemoInstance: s.isDemoInstance
    }));
    const hasEnvAdmin = Boolean(
      process.env.VDA_ADMIN_BOOTSTRAP_PASSWORD?.trim() && process.env.VDA_ADMIN_BOOTSTRAP_PASSWORD.trim().length >= 10
    );
    const hasAnyAdmin = Array.from(this.store.users.values()).some(
      (u) => u.schoolId === schoolId && (u.role === "school_admin" || u.role === "super_admin")
    );
    return {
      schools,
      smsProviderConfigured: this.smsProvider.isConfigured,
      smsProviderName: this.smsProvider.providerName,
      firebaseAdminConfigured: Boolean(
        process.env.FIREBASE_PROJECT_ID?.trim() && process.env.FIREBASE_CLIENT_EMAIL?.trim()
      ),
      ephemeralPreviewSecrets: isUsingEphemeralAuthSecrets(),
      adminBootstrapRequired: !hasEnvAdmin && !hasAnyAdmin && !this.store.claimedBootstrapSchools.has(schoolId),
      adminEnvOverrideActive: hasEnvAdmin
    };
  }
  /** One-time first-run school_admin setup when no env passcode or admin account exists yet. */
  bootstrapInitialAdmin(rawInput) {
    const parsed = bootstrapAdminSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message || "Invalid input.");
    }
    const { schoolId, displayName, email, password } = parsed.data;
    if (!this.store.schools.has(schoolId)) {
      throw new AuthServiceError(404, "SCHOOL_NOT_FOUND", "School identifier was not found.");
    }
    const hasEnvOverride = Boolean(
      process.env.VDA_ADMIN_BOOTSTRAP_PASSWORD?.trim() && process.env.VDA_ADMIN_BOOTSTRAP_PASSWORD.trim().length >= 10
    );
    const existingAdmin = Array.from(this.store.users.values()).some(
      (u) => u.schoolId === schoolId && (u.role === "school_admin" || u.role === "super_admin")
    );
    if (hasEnvOverride || existingAdmin || this.store.claimedBootstrapSchools.has(schoolId)) {
      throw new AuthServiceError(
        409,
        "BOOTSTRAP_LOCKED",
        "Initial administrator setup is already complete and locked for this school."
      );
    }
    const nowIso = new Date(this.now()).toISOString();
    const uid = generateRandomId("usr-adm");
    const account = {
      uid,
      schoolId,
      role: "school_admin",
      displayName,
      firstName: deriveFirstName2(displayName),
      email,
      passwordHash: hashSecret(password),
      isActive: true,
      tokenVersion: 1,
      isSyntheticDemo: true,
      createdAtIso: nowIso,
      updatedAtIso: nowIso
    };
    this.store.users.set(uid, account);
    this.store.claimedBootstrapSchools.add(schoolId);
    this.appendAuditLog({
      schoolId,
      actorRole: "school_admin",
      actorName: displayName,
      action: "Claimed initial school administrator account",
      entityType: "auth",
      summary: "Completed one-time initial administrator setup; bootstrap endpoint is now locked."
    });
    return {
      user: this.toSessionUser(account),
      accessToken: this.issueSession(account)
    };
  }
  /** Resolves and validates a Bearer session token against active user + tokenVersion. */
  authenticateToken(rawToken) {
    if (!rawToken || rawToken.length < 16) {
      throw new AuthServiceError(401, "UNAUTHENTICATED", "Sign in to continue.");
    }
    const tokenHash = hashOpaqueToken(rawToken);
    const session = this.store.sessions.get(tokenHash);
    if (!session || this.now() > session.expiresAtMs) {
      if (session) this.store.sessions.delete(tokenHash);
      throw new AuthServiceError(401, "SESSION_EXPIRED", "Your session has expired. Please sign in again.");
    }
    const user = this.store.users.get(session.uid);
    if (!user || !user.isActive || user.tokenVersion !== session.tokenVersion) {
      this.store.sessions.delete(tokenHash);
      throw new AuthServiceError(401, "SESSION_REVOKED", "Your session is no longer valid.");
    }
    if (!isSameSchoolScope(session.schoolId, user.schoolId)) {
      throw new AuthServiceError(403, "SCHOOL_SCOPE_VIOLATION", "Invalid school scope.");
    }
    return this.toSessionUser(user);
  }
  logout(rawToken) {
    if (!rawToken) return;
    this.store.sessions.delete(hashOpaqueToken(rawToken));
  }
  /**
   * Step 1 of Parent Registration / Password Reset.
   * Enumeration-safe: returns the exact same shape and generic message whether or not
   * the mobile number exists in school admission records or already has a parent account.
   */
  async initiateParentOtpChallenge(rawInput, purpose, clientKey) {
    const schema = purpose === "parent_registration" ? parentMobileLookupSchema : forgotPasswordRequestSchema;
    const parsed = schema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message || "Enter a valid mobile number.");
    }
    const { schoolId, mobileNumber } = parsed.data;
    const normalized = normalizeIndianMobile(mobileNumber);
    if (!normalized) {
      throw new AuthServiceError(400, "INVALID_MOBILE", "Enter a valid 10-digit Indian mobile number.");
    }
    const mobileE164 = toIndianE164(normalized);
    const mobileBlindIndex = computeMobileBlindIndex(schoolId, mobileE164);
    this.checkRateLimit(`otp:ip:${clientKey}`, 12);
    this.checkRateLimit(`otp:mob:${schoolId}:${mobileBlindIndex}`, 5);
    const schoolExists = this.store.schools.has(schoolId);
    const matchingAdmissions = schoolExists ? Array.from(this.store.students.values()).filter(
      (s) => s.schoolId === schoolId && s.parentMobileBlindIndex === mobileBlindIndex
    ) : [];
    const existingParent = schoolExists ? Array.from(this.store.users.values()).find(
      (u) => u.schoolId === schoolId && u.role === "parent" && u.mobileBlindIndex === mobileBlindIndex
    ) : void 0;
    const isEligibleTarget = purpose === "parent_registration" ? matchingAdmissions.length > 0 && !existingParent : Boolean(existingParent && existingParent.isActive);
    const nowMs = this.now();
    const challengeId = generateRandomId("chl");
    const otpCode = isEligibleTarget ? generateSixDigitOtp() : null;
    let deliveryStatus = this.smsProvider.isConfigured ? "sent" : "provider_not_configured";
    if (isEligibleTarget && otpCode) {
      const dispatch = await this.smsProvider.sendOtp({
        schoolId,
        mobileE164,
        otpCode,
        purpose,
        expiresInMinutes: OTP_TTL_MS / 6e4
      });
      deliveryStatus = dispatch.status;
    }
    this.store.challenges.set(challengeId, {
      challengeId,
      schoolId,
      purpose,
      mobileBlindIndex,
      isEligibleTarget,
      otpHash: otpCode && deliveryStatus === "sent" ? hashSecret(otpCode) : null,
      encryptedMobileDestination: isEligibleTarget && deliveryStatus === "sent" ? encryptOtpDestination({ mobileE164, schoolId, challengeId, purpose }) : null,
      expiresAtMs: nowMs + OTP_TTL_MS,
      resendAvailableAtMs: nowMs + OTP_RESEND_COOLDOWN_MS,
      resendCount: 0,
      maxResends: OTP_MAX_RESENDS,
      attempts: 0,
      maxAttempts: OTP_MAX_ATTEMPTS,
      consumed: false,
      createdAtMs: nowMs
    });
    const responseMessage = deliveryStatus === "provider_not_configured" ? "Live SMS OTP delivery is not yet configured on this server. Connect an authorized SMS gateway before live parent verification can proceed." : GENERIC_OTP_INIT_MESSAGE;
    return {
      challengeId,
      deliveryStatus,
      expiresInSeconds: OTP_TTL_MS / 1e3,
      resendCooldownSeconds: OTP_RESEND_COOLDOWN_MS / 1e3,
      maxAttempts: OTP_MAX_ATTEMPTS,
      message: responseMessage,
      smsConfigured: this.smsProvider.isConfigured
    };
  }
  /** Enforces cooldown and maximum resend count before dispatching a fresh OTP hash. */
  async resendParentOtpChallenge(challengeId, clientKey) {
    this.checkRateLimit(`otp:resend:${clientKey}`, 10);
    const challenge = this.store.challenges.get(challengeId);
    if (!challenge || challenge.consumed) {
      throw new AuthServiceError(400, "INVALID_CHALLENGE", "Verification session is invalid or expired.");
    }
    const nowMs = this.now();
    if (nowMs > challenge.expiresAtMs) {
      challenge.consumed = true;
      challenge.otpHash = null;
      challenge.encryptedMobileDestination = null;
      throw new AuthServiceError(400, "OTP_EXPIRED", "Verification session expired. Start again.");
    }
    if (challenge.resendCount >= challenge.maxResends) {
      throw new AuthServiceError(429, "RESEND_LIMIT", "Maximum resend attempts reached. Please start again later.");
    }
    if (nowMs < challenge.resendAvailableAtMs) {
      const waitSec = Math.ceil((challenge.resendAvailableAtMs - nowMs) / 1e3);
      throw new AuthServiceError(429, "RESEND_COOLDOWN", `Please wait ${waitSec}s before requesting another code.`);
    }
    challenge.resendCount += 1;
    challenge.resendAvailableAtMs = nowMs + OTP_RESEND_COOLDOWN_MS;
    challenge.expiresAtMs = nowMs + OTP_TTL_MS;
    challenge.attempts = 0;
    let deliveryStatus = this.smsProvider.isConfigured ? "sent" : "provider_not_configured";
    if (challenge.isEligibleTarget) {
      if (!this.smsProvider.isConfigured) {
        deliveryStatus = "provider_not_configured";
        challenge.otpHash = null;
        challenge.encryptedMobileDestination = null;
      } else {
        const decryptedMobile = decryptOtpDestination({
          payload: challenge.encryptedMobileDestination,
          schoolId: challenge.schoolId,
          challengeId: challenge.challengeId,
          purpose: challenge.purpose
        });
        if (!decryptedMobile || !/^\+91[6-9]\d{9}$/.test(decryptedMobile)) {
          challenge.consumed = true;
          challenge.otpHash = null;
          challenge.encryptedMobileDestination = null;
          throw new AuthServiceError(
            400,
            "INVALID_CHALLENGE",
            "Verification session is invalid or expired. Please start again."
          );
        }
        const otpCode = generateSixDigitOtp();
        const dispatch = await this.smsProvider.sendOtp({
          schoolId: challenge.schoolId,
          mobileE164: decryptedMobile,
          otpCode,
          purpose: challenge.purpose,
          expiresInMinutes: OTP_TTL_MS / 6e4
        });
        deliveryStatus = dispatch.status;
        challenge.otpHash = dispatch.status === "sent" ? hashSecret(otpCode) : null;
      }
    }
    return {
      challengeId: challenge.challengeId,
      deliveryStatus,
      expiresInSeconds: OTP_TTL_MS / 1e3,
      resendCooldownSeconds: OTP_RESEND_COOLDOWN_MS / 1e3,
      maxAttempts: challenge.maxAttempts,
      message: deliveryStatus === "provider_not_configured" ? "Live SMS OTP delivery is not configured on this server yet." : GENERIC_OTP_INIT_MESSAGE,
      smsConfigured: this.smsProvider.isConfigured
    };
  }
  /** Step 2: Verifies 6-digit OTP against salted scrypt hash with expiry and attempt limits. */
  verifyOtpChallenge(rawInput, clientKey) {
    this.checkRateLimit(`otp:verify:${clientKey}`, 20);
    const parsed = otpVerifyRequestSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message || "Enter the 6-digit code.");
    }
    const challenge = this.store.challenges.get(parsed.data.challengeId);
    if (!challenge || challenge.consumed) {
      throw new AuthServiceError(400, "INVALID_OTP", "Invalid or expired verification code.");
    }
    const nowMs = this.now();
    if (nowMs > challenge.expiresAtMs) {
      challenge.consumed = true;
      challenge.otpHash = null;
      challenge.encryptedMobileDestination = null;
      throw new AuthServiceError(400, "OTP_EXPIRED", "Verification code has expired. Request a new code.");
    }
    if (challenge.attempts >= challenge.maxAttempts) {
      challenge.consumed = true;
      challenge.otpHash = null;
      challenge.encryptedMobileDestination = null;
      throw new AuthServiceError(429, "OTP_ATTEMPTS_EXCEEDED", "Too many incorrect attempts. Start a new verification.");
    }
    challenge.attempts += 1;
    if (!challenge.isEligibleTarget || !challenge.otpHash) {
      throw new AuthServiceError(400, "INVALID_OTP", "Invalid or expired verification code.");
    }
    const matched = verifySecret(parsed.data.otpCode, challenge.otpHash);
    if (!matched) {
      if (challenge.attempts >= challenge.maxAttempts) {
        challenge.consumed = true;
        challenge.otpHash = null;
        challenge.encryptedMobileDestination = null;
        throw new AuthServiceError(429, "OTP_ATTEMPTS_EXCEEDED", "Too many incorrect attempts. Start a new verification.");
      }
      throw new AuthServiceError(400, "INVALID_OTP", "Invalid verification code. Please try again.");
    }
    challenge.consumed = true;
    challenge.otpHash = null;
    challenge.encryptedMobileDestination = null;
    const rawRegToken = generateOpaqueToken(32);
    const regTokenHash = hashOpaqueToken(rawRegToken);
    this.store.registrationTokens.set(regTokenHash, {
      tokenHash: regTokenHash,
      schoolId: challenge.schoolId,
      purpose: challenge.purpose,
      mobileBlindIndex: challenge.mobileBlindIndex,
      expiresAtMs: nowMs + REGISTRATION_TOKEN_TTL_MS,
      consumed: false
    });
    return {
      verified: true,
      registrationToken: rawRegToken,
      expiresInSeconds: REGISTRATION_TOKEN_TTL_MS / 1e3,
      message: "Mobile number verified. Create a secure password to finish."
    };
  }
  /**
   * Step 3: Completes parent registration from a single-use verified token,
   * prevents duplicate parent accounts, links all eligible children in the same school,
   * and provisions student accounts (random hashed passwords, zero plaintext stored).
   */
  completeParentRegistration(rawInput) {
    const parsed = parentRegistrationCompleteSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message || "Invalid registration data.");
    }
    const tokenHash = hashOpaqueToken(parsed.data.registrationToken);
    const regToken = this.store.registrationTokens.get(tokenHash);
    if (!regToken || regToken.consumed || regToken.purpose !== "parent_registration" || this.now() > regToken.expiresAtMs) {
      throw new AuthServiceError(401, "INVALID_TOKEN", "Verification session expired. Please verify your mobile again.");
    }
    const { schoolId, mobileBlindIndex } = regToken;
    const duplicateParent = Array.from(this.store.users.values()).find(
      (u) => u.schoolId === schoolId && u.role === "parent" && u.mobileBlindIndex === mobileBlindIndex
    );
    if (duplicateParent) {
      regToken.consumed = true;
      throw new AuthServiceError(
        409,
        "DUPLICATE_PARENT",
        "An account is already registered for this mobile number. Please sign in or use Forgot Password."
      );
    }
    const eligibleStudents = Array.from(this.store.students.values()).filter(
      (s) => s.schoolId === schoolId && s.parentMobileBlindIndex === mobileBlindIndex
    );
    if (eligibleStudents.length === 0) {
      regToken.consumed = true;
      throw new AuthServiceError(403, "NOT_ELIGIBLE", "No eligible student admission records found for registration.");
    }
    regToken.consumed = true;
    const nowIso = new Date(this.now()).toISOString();
    const displayName = parsed.data.displayName || eligibleStudents[0].parentName || "Parent Account";
    const parentUid = generateRandomId("usr-par");
    const parentAccount = {
      uid: parentUid,
      schoolId,
      role: "parent",
      displayName,
      firstName: deriveFirstName2(displayName),
      mobileBlindIndex,
      mobileMasked: eligibleStudents[0].parentMobileMasked,
      passwordHash: hashSecret(parsed.data.password),
      isActive: true,
      tokenVersion: 1,
      isSyntheticDemo: eligibleStudents.some((s) => s.isSyntheticDemo),
      createdAtIso: nowIso,
      updatedAtIso: nowIso
    };
    this.store.users.set(parentUid, parentAccount);
    for (const student of eligibleStudents) {
      this.ensureStudentAccountProvisioned(student, nowIso);
      const linkId = `${parentUid}_${student.studentId}`;
      this.store.parentChildLinks.set(linkId, {
        id: linkId,
        schoolId,
        parentId: parentUid,
        parentUid,
        studentId: student.studentId,
        relationship: student.relationship,
        verificationStatus: "school_approved",
        approvedAt: nowIso.slice(0, 10)
      });
    }
    this.appendAuditLog({
      schoolId,
      actorRole: "parent",
      actorName: parentAccount.displayName,
      action: "Completed verified parent registration",
      entityType: "parent_link",
      summary: `Linked parent account to ${eligibleStudents.length} eligible student record(s) after OTP verification.`
    });
    const accessToken = this.issueSession(parentAccount);
    return {
      user: this.toSessionUser(parentAccount),
      accessToken,
      linkedStudentCount: eligibleStudents.length,
      linkedStudents: eligibleStudents.map((s) => ({
        studentId: s.studentId,
        displayName: s.displayName,
        className: s.className,
        sectionName: s.sectionName,
        admissionCode: s.admissionCode,
        username: s.username
      })),
      message: "Parent account created and linked to your verified children. Generate student passwords safely from your signed-in account."
    };
  }
  /** Ensures a student account exists with a CSPRNG scrypt-hashed password (never stored in plaintext). */
  ensureStudentAccountProvisioned(student, nowIso) {
    if (student.userId) {
      const existing = this.store.users.get(student.userId);
      if (existing) return existing;
    }
    const uid = generateRandomId("usr-stu");
    const generatedPassword = generateSecureStudentPassword(14);
    const account = {
      uid,
      schoolId: student.schoolId,
      role: "student",
      displayName: student.displayName,
      firstName: student.firstName,
      username: student.username,
      passwordHash: hashSecret(generatedPassword),
      isActive: true,
      tokenVersion: 1,
      isSyntheticDemo: student.isSyntheticDemo,
      studentId: student.studentId,
      createdAtIso: nowIso,
      updatedAtIso: nowIso
    };
    this.store.users.set(uid, account);
    student.userId = uid;
    this.store.studentCredentialMeta.set(student.studentId, {
      studentId: student.studentId,
      schoolId: student.schoolId,
      username: student.username,
      passwordHashAlgorithm: "scrypt",
      studentCanChangePassword: false,
      parentManagedOnly: true,
      resetCount: 0,
      updatedAtIso: nowIso
    });
    return account;
  }
  /** Completes parent password reset using a verified single-use token and revokes prior sessions. */
  completeParentPasswordReset(rawInput) {
    const parsed = forgotPasswordResetSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message || "Invalid reset input.");
    }
    const tokenHash = hashOpaqueToken(parsed.data.registrationToken);
    const regToken = this.store.registrationTokens.get(tokenHash);
    if (!regToken || regToken.consumed || regToken.purpose !== "password_reset" || this.now() > regToken.expiresAtMs) {
      throw new AuthServiceError(401, "INVALID_TOKEN", "Verification session expired. Request a new code.");
    }
    const parent = Array.from(this.store.users.values()).find(
      (u) => u.schoolId === regToken.schoolId && u.role === "parent" && u.mobileBlindIndex === regToken.mobileBlindIndex && u.isActive
    );
    regToken.consumed = true;
    if (!parent) {
      throw new AuthServiceError(400, "RESET_FAILED", "Unable to reset password for this account.");
    }
    parent.passwordHash = hashSecret(parsed.data.newPassword);
    parent.tokenVersion += 1;
    parent.updatedAtIso = new Date(this.now()).toISOString();
    this.appendAuditLog({
      schoolId: parent.schoolId,
      actorRole: "parent",
      actorName: parent.displayName,
      action: "Reset parent password",
      entityType: "credential_reset",
      summary: "Parent password updated after OTP verification; prior sessions revoked."
    });
    return {
      reset: true,
      message: "Password updated successfully. Sign in with your new password."
    };
  }
  verifyPasswordWithLockout(lockKey, user, password) {
    const nowMs = this.now();
    const lock = this.store.failedLogins.get(lockKey);
    if (lock && lock.lockedUntilMs > nowMs) {
      throw new AuthServiceError(
        429,
        "ACCOUNT_LOCKED",
        "Too many failed sign-in attempts. Please wait 15 minutes and try again."
      );
    }
    const ok = Boolean(user && user.isActive && verifySecret(password, user.passwordHash));
    if (!ok || !user) {
      const nextCount = (lock && lock.lockedUntilMs <= nowMs ? 0 : lock?.count ?? 0) + 1;
      this.store.failedLogins.set(lockKey, {
        count: nextCount,
        lockedUntilMs: nextCount >= LOGIN_MAX_FAILED ? nowMs + LOGIN_LOCKOUT_MS : 0
      });
      throw new AuthServiceError(401, "INVALID_CREDENTIALS", GENERIC_LOGIN_ERROR);
    }
    this.store.failedLogins.delete(lockKey);
    return user;
  }
  loginParent(rawInput) {
    const parsed = parentLoginSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message || "Invalid login details.");
    }
    const mobile10 = normalizeIndianMobile(parsed.data.mobileNumber);
    const mobileBlindIndex = computeMobileBlindIndex(parsed.data.schoolId, toIndianE164(mobile10));
    const user = Array.from(this.store.users.values()).find(
      (u) => u.schoolId === parsed.data.schoolId && u.role === "parent" && u.mobileBlindIndex === mobileBlindIndex
    );
    const verified = this.verifyPasswordWithLockout(
      `par:${parsed.data.schoolId}:${mobileBlindIndex}`,
      user,
      parsed.data.password
    );
    return { user: this.toSessionUser(verified), accessToken: this.issueSession(verified) };
  }
  loginStudent(rawInput) {
    const parsed = studentLoginSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message || "Invalid login details.");
    }
    const username = parsed.data.username.toLowerCase();
    const user = Array.from(this.store.users.values()).find(
      (u) => u.schoolId === parsed.data.schoolId && u.role === "student" && u.username?.toLowerCase() === username
    );
    const verified = this.verifyPasswordWithLockout(
      `stu:${parsed.data.schoolId}:${username}`,
      user,
      parsed.data.password
    );
    return { user: this.toSessionUser(verified), accessToken: this.issueSession(verified) };
  }
  loginStaff(rawInput) {
    const parsed = staffLoginSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message || "Invalid login details.");
    }
    const email = parsed.data.email.toLowerCase();
    const user = Array.from(this.store.users.values()).find(
      (u) => u.schoolId === parsed.data.schoolId && u.role !== "parent" && u.role !== "student" && u.email?.toLowerCase() === email
    );
    const verified = this.verifyPasswordWithLockout(
      `stf:${parsed.data.schoolId}:${email}`,
      user,
      parsed.data.password
    );
    return { user: this.toSessionUser(verified), accessToken: this.issueSession(verified) };
  }
  /** Students are strictly forbidden from changing or resetting their own passwords. */
  rejectStudentSelfPasswordChange(actor) {
    if (actor.role === "student") {
      throw new AuthServiceError(
        403,
        "STUDENT_PASSWORD_LOCKED",
        "Students cannot change their own password. Ask your verified parent to generate a new password."
      );
    }
    throw new AuthServiceError(
      403,
      "PASSWORD_RESET_POLICY",
      "Use the authorized password reset flow for your account type."
    );
  }
  /** Returns ONLY children linked via a school-approved parentChildLink in the same school. */
  listLinkedChildrenForParent(actor) {
    if (actor.role !== "parent") {
      throw new AuthServiceError(403, "FORBIDDEN", "Only parent accounts may view linked children credentials.");
    }
    const links = Array.from(this.store.parentChildLinks.values()).filter(
      (l) => l.schoolId === actor.schoolId && l.parentUid === actor.uid && l.verificationStatus === "school_approved"
    );
    return links.map((link) => {
      const student = this.store.students.get(link.studentId);
      if (!student || student.schoolId !== actor.schoolId) return null;
      const meta = this.store.studentCredentialMeta.get(student.studentId);
      return {
        studentId: student.studentId,
        admissionCode: student.admissionCode,
        displayName: student.displayName,
        className: student.className,
        sectionName: student.sectionName,
        username: student.username,
        relationship: link.relationship,
        resetCount: meta?.resetCount ?? 0,
        lastResetAtIso: meta?.lastResetAtIso,
        studentCanChangePassword: false
      };
    }).filter((x) => Boolean(x));
  }
  /**
   * Parent-only student password reset.
   * Verifies `school_approved` parent-child link within matching `schoolId`,
   * generates a new CSPRNG password, stores ONLY its scrypt hash, revokes existing student sessions,
   * logs the reset event, and returns the plaintext password strictly ONCE in the HTTP response.
   */
  resetStudentPasswordByParent(actor, studentId) {
    if (!canInitiateStudentPasswordReset(actor.role)) {
      throw new AuthServiceError(
        403,
        "PARENT_ONLY_RESET",
        "Only the verified parent account may reset a student password."
      );
    }
    const student = this.store.students.get(studentId);
    if (!student) {
      throw new AuthServiceError(404, "STUDENT_NOT_FOUND", "Student record was not found.");
    }
    const allowed = canParentAccessStudent({
      parentId: actor.uid,
      parentSchoolId: actor.schoolId,
      studentId: student.studentId,
      studentSchoolId: student.schoolId,
      links: Array.from(this.store.parentChildLinks.values())
    });
    if (!allowed) {
      throw new AuthServiceError(
        403,
        "UNAUTHORIZED_LINK",
        "You are not authorized to reset credentials for this student."
      );
    }
    const nowIso = new Date(this.now()).toISOString();
    const studentAccount = this.ensureStudentAccountProvisioned(student, nowIso);
    const newPassword = generateSecureStudentPassword(14);
    studentAccount.passwordHash = hashSecret(newPassword);
    studentAccount.tokenVersion += 1;
    studentAccount.updatedAtIso = nowIso;
    const prevMeta = this.store.studentCredentialMeta.get(student.studentId);
    this.store.studentCredentialMeta.set(student.studentId, {
      studentId: student.studentId,
      schoolId: student.schoolId,
      username: student.username,
      passwordHashAlgorithm: "scrypt",
      studentCanChangePassword: false,
      parentManagedOnly: true,
      resetCount: (prevMeta?.resetCount ?? 0) + 1,
      lastResetAtIso: nowIso,
      lastResetByUid: actor.uid,
      updatedAtIso: nowIso
    });
    this.appendAuditLog({
      schoolId: actor.schoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action: "Reset linked student password",
      entityType: "credential_reset",
      summary: `Generated a new one-time password for student ${student.admissionCode} (${student.username}); prior sessions revoked.`
    });
    return {
      studentId: student.studentId,
      studentName: student.displayName,
      admissionCode: student.admissionCode,
      username: student.username,
      oneTimePassword: newPassword,
      generatedAtIso: nowIso,
      studentCanChangePassword: false,
      notice: "Shown once only. VDA Connect stores only a salted cryptographic hash and cannot retrieve this password again."
    };
  }
  /** Admin guard enforcing school_admin / super_admin scope. */
  assertAdmin(actor, targetSchoolId) {
    if (actor.role !== "school_admin" && actor.role !== "super_admin") {
      throw new AuthServiceError(403, "FORBIDDEN", "Administrator access is required.");
    }
    if (targetSchoolId && actor.role !== "super_admin" && !isSameSchoolScope(actor.schoolId, targetSchoolId)) {
      throw new AuthServiceError(403, "CROSS_SCHOOL_DENIED", "You cannot access another school\u2019s records.");
    }
  }
  listStaffAccounts(actor, schoolId) {
    this.assertAdmin(actor, schoolId);
    return Array.from(this.store.users.values()).filter(
      (u) => u.schoolId === schoolId && u.role !== "parent" && u.role !== "student"
    ).map((u) => ({
      uid: u.uid,
      schoolId: u.schoolId,
      role: u.role,
      displayName: u.displayName,
      firstName: u.firstName,
      email: u.email || "",
      employeeCode: u.employeeCode,
      department: u.department,
      isActive: u.isActive,
      createdAtIso: u.createdAtIso,
      isSyntheticDemo: u.isSyntheticDemo
    }));
  }
  createStaffAccount(actor, rawInput) {
    const parsed = staffAccountCreateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message || "Invalid staff details.");
    }
    const { schoolId, displayName, email, role, employeeCode, department, initialPassword } = parsed.data;
    this.assertAdmin(actor, schoolId);
    if (!canAssignRole({
      actorRole: actor.role,
      actorSchoolId: actor.schoolId,
      targetSchoolId: schoolId,
      targetRole: role
    })) {
      throw new AuthServiceError(
        403,
        "ROLE_ESCALATION_DENIED",
        "You do not have permission to assign this role."
      );
    }
    const duplicate = Array.from(this.store.users.values()).find(
      (u) => u.schoolId === schoolId && u.email?.toLowerCase() === email.toLowerCase()
    );
    if (duplicate) {
      throw new AuthServiceError(409, "DUPLICATE_EMAIL", "A staff account with this email already exists in this school.");
    }
    const nowIso = new Date(this.now()).toISOString();
    const uid = generateRandomId("usr-stf");
    const account = {
      uid,
      schoolId,
      role,
      displayName,
      firstName: deriveFirstName2(displayName),
      email,
      employeeCode: employeeCode || void 0,
      department: department || void 0,
      passwordHash: hashSecret(initialPassword),
      isActive: true,
      tokenVersion: 1,
      isSyntheticDemo: true,
      createdAtIso: nowIso,
      updatedAtIso: nowIso
    };
    this.store.users.set(uid, account);
    this.appendAuditLog({
      schoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action: `Created ${role} staff account`,
      entityType: "role",
      summary: `Provisioned ${displayName} (${email}) with role ${role}.`
    });
    return {
      uid: account.uid,
      schoolId: account.schoolId,
      role: account.role,
      displayName: account.displayName,
      firstName: account.firstName,
      email: account.email || "",
      employeeCode: account.employeeCode,
      department: account.department,
      isActive: account.isActive,
      createdAtIso: account.createdAtIso,
      isSyntheticDemo: account.isSyntheticDemo
    };
  }
  updateStaffAccount(actor, targetUid, rawInput) {
    this.assertAdmin(actor);
    const parsed = staffAccountUpdateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message || "Invalid account update.");
    }
    const target = this.store.users.get(targetUid);
    if (!target || target.role === "parent" || target.role === "student") {
      throw new AuthServiceError(404, "STAFF_NOT_FOUND", "Staff account was not found.");
    }
    if (!canManageAccount({
      actorUid: actor.uid,
      actorRole: actor.role,
      actorSchoolId: actor.schoolId,
      targetUid: target.uid,
      targetRole: target.role,
      targetSchoolId: target.schoolId
    })) {
      throw new AuthServiceError(
        403,
        "ACCOUNT_MANAGEMENT_DENIED",
        "You are not authorized to modify this account."
      );
    }
    if (parsed.data.role && !canAssignRole({
      actorRole: actor.role,
      actorSchoolId: actor.schoolId,
      targetSchoolId: target.schoolId,
      targetRole: parsed.data.role
    })) {
      throw new AuthServiceError(
        403,
        "ROLE_ESCALATION_DENIED",
        "You do not have permission to assign this role."
      );
    }
    const prevRole = target.role;
    const prevActive = target.isActive;
    if (parsed.data.role !== void 0) target.role = parsed.data.role;
    if (parsed.data.isActive !== void 0) target.isActive = parsed.data.isActive;
    if (parsed.data.displayName !== void 0) {
      target.displayName = parsed.data.displayName;
      target.firstName = deriveFirstName2(parsed.data.displayName);
    }
    if (parsed.data.department !== void 0) target.department = parsed.data.department;
    if (prevRole !== target.role || prevActive !== target.isActive) {
      target.tokenVersion += 1;
    }
    target.updatedAtIso = new Date(this.now()).toISOString();
    this.appendAuditLog({
      schoolId: target.schoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action: prevActive && !target.isActive ? "Deactivated staff account" : prevRole !== target.role ? "Updated staff role" : "Updated staff account",
      entityType: prevActive !== target.isActive ? "account_status" : "role",
      summary: `${target.displayName} (${target.email || target.uid}): role ${prevRole} \u2192 ${target.role}, active ${prevActive} \u2192 ${target.isActive}.`
    });
    return {
      uid: target.uid,
      schoolId: target.schoolId,
      role: target.role,
      displayName: target.displayName,
      firstName: target.firstName,
      email: target.email || "",
      employeeCode: target.employeeCode,
      department: target.department,
      isActive: target.isActive,
      createdAtIso: target.createdAtIso,
      isSyntheticDemo: target.isSyntheticDemo
    };
  }
  /** Dry-run validator for CSV/XLSX official student records (zero DB writes). */
  validateStudentImport(params) {
    this.assertAdmin(params.actor, params.schoolId);
    const parsedYear = academicYearSchema.safeParse(params.academicYear);
    if (!parsedYear.success) {
      throw new AuthServiceError(400, "INVALID_YEAR", parsedYear.error.issues[0]?.message || "Invalid academic year.");
    }
    const existingAdmissions = /* @__PURE__ */ new Map();
    const usedUsernames = /* @__PURE__ */ new Set();
    for (const s of this.store.students.values()) {
      if (s.schoolId === params.schoolId) {
        existingAdmissions.set(s.admissionCode.toLowerCase(), s);
        usedUsernames.add(s.username.toLowerCase());
      }
    }
    const seenAdmissionMobile = /* @__PURE__ */ new Map();
    const allIssues = [];
    const previewRows = [];
    for (const rec of params.records) {
      const rowIssues = [];
      const candidate = {
        admissionId: rec.data.admissionId || "",
        fullName: rec.data.fullName || "",
        className: rec.data.className || "",
        sectionName: rec.data.sectionName || "",
        rollNumber: rec.data.rollNumber || "",
        parentMobile: normalizeIndianMobile(rec.data.parentMobile || "") || rec.data.parentMobile || "",
        academicYear: rec.data.academicYear || params.academicYear,
        schoolId: rec.data.schoolId || void 0,
        parentName: rec.data.parentName || void 0,
        relationship: rec.data.relationship ? rec.data.relationship.toLowerCase() : void 0
      };
      const parsed = studentImportRowSchema.safeParse(candidate);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          rowIssues.push({
            rowNumber: rec.rowNumber,
            field: String(issue.path[0] || "row"),
            severity: "error",
            code: "INVALID_FIELD",
            message: issue.message
          });
        }
      }
      const safeSchoolId = parsed.success ? parsed.data.schoolId : candidate.schoolId;
      if (safeSchoolId && safeSchoolId !== params.schoolId) {
        rowIssues.push({
          rowNumber: rec.rowNumber,
          field: "schoolId",
          severity: "error",
          code: "SCHOOL_MISMATCH",
          message: `Row schoolId "${safeSchoolId}" does not match target school "${params.schoolId}".`
        });
      }
      const rowYear = parsed.success ? parsed.data.academicYear : candidate.academicYear;
      if (rowYear && rowYear !== parsedYear.data) {
        rowIssues.push({
          rowNumber: rec.rowNumber,
          field: "academicYear",
          severity: "error",
          code: "ACADEMIC_YEAR_MISMATCH",
          message: `Row academicYear "${rowYear}" does not match selected batch year "${parsedYear.data}".`
        });
      }
      let generatedUsername = "";
      if (parsed.success) {
        const admKey = parsed.data.admissionId.toLowerCase();
        const mobHash = computeMobileBlindIndex(params.schoolId, toIndianE164(parsed.data.parentMobile));
        const seenInFile = seenAdmissionMobile.get(admKey);
        if (seenInFile) {
          if (seenInFile.mobileHash !== mobHash) {
            rowIssues.push({
              rowNumber: rec.rowNumber,
              field: "parentMobile",
              severity: "error",
              code: "CONFLICTING_PARENT_MOBILE",
              message: `Duplicate admission ID "${parsed.data.admissionId}" conflicts with a different parent mobile from row ${seenInFile.rowNumber}.`
            });
          } else {
            rowIssues.push({
              rowNumber: rec.rowNumber,
              field: "admissionId",
              severity: "error",
              code: "DUPLICATE_ADMISSION_IN_FILE",
              message: `Duplicate admission ID "${parsed.data.admissionId}" also appears on row ${seenInFile.rowNumber}.`
            });
          }
        } else {
          seenAdmissionMobile.set(admKey, { rowNumber: rec.rowNumber, mobileHash: mobHash });
        }
        const existing = existingAdmissions.get(admKey);
        if (existing) {
          if (existing.parentMobileBlindIndex !== mobHash) {
            rowIssues.push({
              rowNumber: rec.rowNumber,
              field: "parentMobile",
              severity: "error",
              code: "CONFLICTING_PARENT_MOBILE",
              message: `Admission ID "${parsed.data.admissionId}" already exists with a different registered parent mobile number.`
            });
          } else {
            rowIssues.push({
              rowNumber: rec.rowNumber,
              field: "admissionId",
              severity: "error",
              code: "DUPLICATE_ADMISSION_EXISTING",
              message: `Admission ID "${parsed.data.admissionId}" already exists in this school.`
            });
          }
        }
        generatedUsername = generateStudentUsername({
          fullName: parsed.data.fullName,
          admissionId: parsed.data.admissionId,
          existingUsernames: usedUsernames
        });
        usedUsernames.add(generatedUsername.toLowerCase());
      }
      const hasError = rowIssues.some((i) => i.severity === "error");
      const hasWarning = rowIssues.some((i) => i.severity === "warning");
      allIssues.push(...rowIssues);
      previewRows.push({
        rowNumber: rec.rowNumber,
        admissionId: parsed.success ? parsed.data.admissionId : candidate.admissionId,
        fullName: parsed.success ? parsed.data.fullName : candidate.fullName,
        className: parsed.success ? parsed.data.className : candidate.className,
        sectionName: parsed.success ? parsed.data.sectionName : candidate.sectionName,
        rollNumber: parsed.success ? parsed.data.rollNumber : Number(candidate.rollNumber) || 0,
        parentMobile: parsed.success ? maskIndianMobile(parsed.data.parentMobile) : candidate.parentMobile,
        academicYear: rowYear,
        schoolId: params.schoolId,
        parentName: parsed.success ? parsed.data.parentName : candidate.parentName,
        relationship: parsed.success ? parsed.data.relationship : candidate.relationship,
        generatedUsername,
        status: hasError ? "error" : hasWarning ? "warning" : "valid",
        issues: rowIssues
      });
    }
    const errorCount = allIssues.filter((i) => i.severity === "error").length;
    const warningCount = allIssues.filter((i) => i.severity === "warning").length;
    const validRowsCount = previewRows.filter((r) => r.status !== "error").length;
    return {
      schoolId: params.schoolId,
      academicYear: parsedYear.data,
      fileName: params.fileName,
      totalRows: previewRows.length,
      validRowsCount,
      errorCount,
      warningCount,
      canCommit: previewRows.length > 0 && errorCount === 0,
      previewRows,
      issues: allIssues
    };
  }
  /**
   * Commits a previously validated import batch atomically.
   * Re-validates every row server-side before creating any student record,
   * auto-provisions hashed student accounts, links existing verified parents,
   * and writes an immutable audit log entry.
   */
  commitStudentImport(params) {
    const report = this.validateStudentImport(params);
    if (!report.canCommit) {
      throw new AuthServiceError(
        422,
        "IMPORT_VALIDATION_FAILED",
        `Import blocked: resolve ${report.errorCount} validation error(s) before committing.`
      );
    }
    const nowIso = new Date(this.now()).toISOString();
    const usedUsernames = new Set(
      Array.from(this.store.students.values()).filter((s) => s.schoolId === params.schoolId).map((s) => s.username.toLowerCase())
    );
    const provisionedStudents = [];
    let linkedParentsCount = 0;
    for (const rec of params.records) {
      const parsed = studentImportRowSchema.parse({
        admissionId: rec.data.admissionId,
        fullName: rec.data.fullName,
        className: rec.data.className,
        sectionName: rec.data.sectionName,
        rollNumber: rec.data.rollNumber,
        parentMobile: normalizeIndianMobile(rec.data.parentMobile || "") || "",
        academicYear: rec.data.academicYear || params.academicYear,
        schoolId: rec.data.schoolId || void 0,
        parentName: rec.data.parentName || void 0,
        relationship: rec.data.relationship ? rec.data.relationship.toLowerCase() : void 0
      });
      const mobileBlindIndex = computeMobileBlindIndex(
        params.schoolId,
        toIndianE164(parsed.parentMobile)
      );
      const username = generateStudentUsername({
        fullName: parsed.fullName,
        admissionId: parsed.admissionId,
        existingUsernames: usedUsernames
      });
      usedUsernames.add(username.toLowerCase());
      const studentId = generateRandomId("stu");
      const admission = {
        studentId,
        schoolId: params.schoolId,
        admissionCode: parsed.admissionId,
        username,
        displayName: parsed.fullName,
        firstName: deriveFirstName2(parsed.fullName),
        classId: deriveClassId(parsed.className, parsed.sectionName),
        className: parsed.className,
        sectionName: parsed.sectionName,
        rollNumber: parsed.rollNumber,
        academicYear: parsed.academicYear,
        parentMobileBlindIndex: mobileBlindIndex,
        parentMobileMasked: maskIndianMobile(parsed.parentMobile),
        parentName: parsed.parentName,
        relationship: parsed.relationship || "guardian",
        isSyntheticDemo: Boolean(this.store.schools.get(params.schoolId)?.isDemoInstance),
        createdAtIso: nowIso
      };
      this.store.students.set(studentId, admission);
      this.ensureStudentAccountProvisioned(admission, nowIso);
      const existingParent = Array.from(this.store.users.values()).find(
        (u) => u.schoolId === params.schoolId && u.role === "parent" && u.mobileBlindIndex === mobileBlindIndex
      );
      if (existingParent) {
        const linkId = `${existingParent.uid}_${studentId}`;
        this.store.parentChildLinks.set(linkId, {
          id: linkId,
          schoolId: params.schoolId,
          parentId: existingParent.uid,
          parentUid: existingParent.uid,
          studentId,
          relationship: admission.relationship,
          verificationStatus: "school_approved",
          approvedAt: nowIso.slice(0, 10)
        });
        linkedParentsCount += 1;
      }
      provisionedStudents.push({
        studentId,
        admissionId: admission.admissionCode,
        displayName: admission.displayName,
        username: admission.username,
        className: admission.className,
        sectionName: admission.sectionName
      });
    }
    const batchId = generateRandomId("imp");
    const log = this.appendAuditLog({
      schoolId: params.schoolId,
      actorRole: params.actor.role,
      actorName: params.actor.displayName,
      action: "Imported official student roster",
      entityType: "student_import",
      summary: `Batch ${batchId} (${params.fileName}): imported ${provisionedStudents.length} student(s) for ${params.academicYear}; auto-linked ${linkedParentsCount} to existing parent accounts.`
    });
    this.store.importBatches.set(batchId, {
      batchId,
      schoolId: params.schoolId,
      academicYear: params.academicYear,
      fileName: params.fileName,
      importedCount: provisionedStudents.length,
      linkedParentsCount,
      committedByUid: params.actor.uid,
      committedByName: params.actor.displayName,
      committedAtIso: nowIso,
      auditLogId: log.id
    });
    return {
      batchId,
      schoolId: params.schoolId,
      academicYear: params.academicYear,
      importedCount: provisionedStudents.length,
      linkedParentsCount,
      committedAtIso: nowIso,
      auditLogId: log.id,
      provisionedStudents
    };
  }
  listAuditLogs(actor, schoolId) {
    this.assertAdmin(actor, schoolId);
    return this.store.auditLogs.filter((l) => l.schoolId === schoolId).slice(0, 100);
  }
};

// server/smsProvider.ts
function createEnvSmsProvider() {
  const provider = (process.env.SMS_PROVIDER || "").trim().toLowerCase();
  const apiKey = (process.env.SMS_API_KEY || "").trim();
  const senderId = (process.env.SMS_SENDER_ID || "").trim();
  if (!provider || !apiKey) {
    return {
      isConfigured: false,
      providerName: "unconfigured",
      async sendOtp() {
        return {
          status: "provider_not_configured",
          providerName: "unconfigured",
          reason: "No live SMS OTP provider is configured on this server. Set SMS_PROVIDER, SMS_API_KEY, SMS_SENDER_ID, and SMS_DLT_TEMPLATE_ID in server secrets to enable real OTP delivery."
        };
      }
    };
  }
  const hasSender = Boolean(senderId);
  return {
    isConfigured: false,
    providerName: provider,
    async sendOtp() {
      return {
        status: "provider_not_configured",
        providerName: provider,
        reason: hasSender ? `SMS provider "${provider}" credentials detected, but the live DLT gateway transport has not been verified for this deployment.` : `SMS provider "${provider}" is missing SMS_SENDER_ID / DLT template configuration.`
      };
    }
  };
}

// server/importParser.ts
import { readSheet } from "read-excel-file/node";
var MAX_IMPORT_BYTES = 5 * 1024 * 1024;
var MAX_IMPORT_ROWS = 1e3;
var HEADER_ALIASES = {
  admissionid: "admissionId",
  admissioncode: "admissionId",
  admissionno: "admissionId",
  admissionnumber: "admissionId",
  fullname: "fullName",
  studentname: "fullName",
  name: "fullName",
  class: "className",
  classname: "className",
  grade: "className",
  section: "sectionName",
  sectionname: "sectionName",
  roll: "rollNumber",
  rollno: "rollNumber",
  rollnumber: "rollNumber",
  parentmobile: "parentMobile",
  guardianmobile: "parentMobile",
  mobilenumber: "parentMobile",
  mobile: "parentMobile",
  phone: "parentMobile",
  academicyear: "academicYear",
  session: "academicYear",
  schoolid: "schoolId",
  parentname: "parentName",
  guardianname: "parentName",
  relationship: "relationship"
};
function normalizeHeader(header) {
  return header.replace(/^\uFEFF/, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}
function parseCsvText(csvText) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  const clean = csvText.replace(/^\uFEFF/, "");
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    const next = clean[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" && next === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i += 1;
    } else if (ch === "\n" || ch === "\r") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim().length > 0));
}
function cellToSafeString(cell) {
  if (cell === null || cell === void 0) return "";
  if (typeof cell === "string") return neutralizeCsvCell(cell.trim());
  if (typeof cell === "number" && Number.isFinite(cell)) return String(cell);
  if (typeof cell === "boolean") return String(cell);
  if (cell instanceof Date) return cell.toISOString().slice(0, 10);
  return neutralizeCsvCell(String(cell).trim());
}
function mapMatrixToRecords(matrix) {
  if (matrix.length < 2) {
    return { records: [], missingHeaders: ["header row + at least one data row"] };
  }
  if (matrix.length - 1 > MAX_IMPORT_ROWS) {
    throw new Error(`Import file exceeds the maximum limit of ${MAX_IMPORT_ROWS} student rows per batch.`);
  }
  const headerCells = matrix[0].map((c) => cellToSafeString(c));
  const mappedHeaders = headerCells.map((raw) => HEADER_ALIASES[normalizeHeader(raw)] || null);
  const requiredFields = [
    "admissionId",
    "fullName",
    "className",
    "sectionName",
    "rollNumber",
    "parentMobile",
    "academicYear"
  ];
  const presentSet = new Set(mappedHeaders.filter(Boolean));
  const missingHeaders = requiredFields.filter((f) => !presentSet.has(f));
  if (missingHeaders.length > 0) {
    return { records: [], missingHeaders };
  }
  const records = [];
  for (let r = 1; r < matrix.length; r += 1) {
    const rawRow = matrix[r];
    if (!rawRow || rawRow.every((c) => cellToSafeString(c) === "")) continue;
    const data = {};
    for (let c = 0; c < mappedHeaders.length; c += 1) {
      const key = mappedHeaders[c];
      if (!key) continue;
      data[key] = cellToSafeString(rawRow[c]);
    }
    records.push({ rowNumber: r + 1, data });
  }
  return { records, missingHeaders: [] };
}
async function parseStudentImportFile(params) {
  if (!params.buffer || params.buffer.length === 0) {
    throw new Error("The uploaded file is empty.");
  }
  if (params.buffer.length > MAX_IMPORT_BYTES) {
    throw new Error("Import file exceeds the 5 MB safety limit.");
  }
  const lowerName = params.fileName.trim().toLowerCase();
  if (lowerName.endsWith(".csv")) {
    const text = params.buffer.toString("utf8");
    const matrix = parseCsvText(text);
    return mapMatrixToRecords(matrix);
  }
  if (lowerName.endsWith(".xlsx")) {
    if (params.buffer.length < 4 || params.buffer[0] !== 80 || params.buffer[1] !== 75) {
      throw new Error("Invalid XLSX file signature. Please upload a genuine .xlsx workbook.");
    }
    const matrix = await readSheet(params.buffer);
    return mapMatrixToRecords(matrix);
  }
  throw new Error("Unsupported file format. Upload a .csv or .xlsx student roster file.");
}

// server/createApp.ts
function getBearerToken(req) {
  const header = req.header("authorization");
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}
function getClientKey(req) {
  return req.ip || req.socket?.remoteAddress || "unknown";
}
function createApiRouter(options) {
  const service = new AuthService({
    store: options?.store,
    smsProvider: options?.smsProvider ?? createEnvSmsProvider(),
    clock: options?.clock
  });
  const router = express.Router();
  router.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  const requireAuth = (req, _res, next) => {
    try {
      const token = getBearerToken(req);
      const user = service.authenticateToken(token);
      req.authUser = user;
      req.rawToken = token || void 0;
      next();
    } catch (err) {
      next(err);
    }
  };
  router.get("/auth/status", (req, res) => {
    const schoolId = typeof req.query.schoolId === "string" ? req.query.schoolId : "vda-krishnapur-demo";
    res.json(service.getPublicStatus(schoolId));
  });
  router.post("/auth/bootstrap-admin", (req, res, next) => {
    try {
      const result = service.bootstrapInitialAdmin(req.body);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });
  router.post("/auth/parent/register/initiate", async (req, res, next) => {
    try {
      const result = await service.initiateParentOtpChallenge(
        req.body,
        "parent_registration",
        getClientKey(req)
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });
  router.post("/auth/parent/register/resend", async (req, res, next) => {
    try {
      const challengeId = typeof req.body?.challengeId === "string" ? req.body.challengeId : "";
      const result = await service.resendParentOtpChallenge(challengeId, getClientKey(req));
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });
  router.post("/auth/otp/verify", (req, res, next) => {
    try {
      const result = service.verifyOtpChallenge(req.body, getClientKey(req));
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });
  router.post("/auth/parent/register/complete", (req, res, next) => {
    try {
      const result = service.completeParentRegistration(req.body);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });
  router.post("/auth/forgot-password/initiate", async (req, res, next) => {
    try {
      const result = await service.initiateParentOtpChallenge(
        req.body,
        "password_reset",
        getClientKey(req)
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });
  router.post("/auth/forgot-password/complete", (req, res, next) => {
    try {
      const result = service.completeParentPasswordReset(req.body);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });
  router.post("/auth/login/parent", (req, res, next) => {
    try {
      res.json(service.loginParent(req.body));
    } catch (err) {
      next(err);
    }
  });
  router.post("/auth/login/student", (req, res, next) => {
    try {
      res.json(service.loginStudent(req.body));
    } catch (err) {
      next(err);
    }
  });
  router.post("/auth/login/staff", (req, res, next) => {
    try {
      res.json(service.loginStaff(req.body));
    } catch (err) {
      next(err);
    }
  });
  router.get("/auth/me", requireAuth, (req, res) => {
    res.json({ user: req.authUser });
  });
  router.post("/auth/logout", (req, res) => {
    service.logout(getBearerToken(req));
    res.json({ signedOut: true });
  });
  router.post("/student/password/change", requireAuth, (req, _res, next) => {
    try {
      service.rejectStudentSelfPasswordChange(req.authUser);
    } catch (err) {
      next(err);
    }
  });
  router.get("/parent/children", requireAuth, (req, res, next) => {
    try {
      res.json({ children: service.listLinkedChildrenForParent(req.authUser) });
    } catch (err) {
      next(err);
    }
  });
  router.post(
    "/parent/students/:studentId/reset-password",
    requireAuth,
    (req, res, next) => {
      try {
        const credential = service.resetStudentPasswordByParent(req.authUser, req.params.studentId);
        res.status(200).json(credential);
      } catch (err) {
        next(err);
      }
    }
  );
  router.get("/admin/staff", requireAuth, (req, res, next) => {
    try {
      const schoolId = typeof req.query.schoolId === "string" ? req.query.schoolId : req.authUser.schoolId;
      res.json({ staff: service.listStaffAccounts(req.authUser, schoolId) });
    } catch (err) {
      next(err);
    }
  });
  router.post("/admin/staff", requireAuth, (req, res, next) => {
    try {
      const created = service.createStaffAccount(req.authUser, req.body);
      res.status(201).json({ staff: created });
    } catch (err) {
      next(err);
    }
  });
  router.patch("/admin/staff/:uid", requireAuth, (req, res, next) => {
    try {
      const updated = service.updateStaffAccount(req.authUser, req.params.uid, req.body);
      res.json({ staff: updated });
    } catch (err) {
      next(err);
    }
  });
  const handleImport = async (req, res, next, commit) => {
    try {
      const fileName = typeof req.body?.fileName === "string" ? req.body.fileName : "";
      const fileBase64 = typeof req.body?.fileBase64 === "string" ? req.body.fileBase64 : "";
      const academicYear = typeof req.body?.academicYear === "string" ? req.body.academicYear : "";
      const schoolId = typeof req.body?.schoolId === "string" && req.body.schoolId.trim() ? req.body.schoolId.trim() : req.authUser.schoolId;
      if (!fileName || !fileBase64) {
        throw new AuthServiceError(400, "MISSING_FILE", "Upload a .csv or .xlsx student roster file.");
      }
      const buffer = Buffer.from(fileBase64, "base64");
      if (buffer.length > MAX_IMPORT_BYTES) {
        throw new AuthServiceError(413, "FILE_TOO_LARGE", "Import file exceeds the 5 MB safety limit.");
      }
      const parsed = await parseStudentImportFile({ fileName, buffer });
      if (parsed.missingHeaders.length > 0) {
        throw new AuthServiceError(
          400,
          "MISSING_HEADERS",
          `Missing required column header(s): ${parsed.missingHeaders.join(", ")}.`
        );
      }
      if (commit) {
        const result = service.commitStudentImport({
          actor: req.authUser,
          schoolId,
          academicYear,
          fileName,
          records: parsed.records
        });
        res.status(201).json(result);
        return;
      }
      const report = service.validateStudentImport({
        actor: req.authUser,
        schoolId,
        academicYear,
        fileName,
        records: parsed.records
      });
      res.status(200).json(report);
    } catch (err) {
      if (err instanceof AuthServiceError) {
        next(err);
        return;
      }
      next(
        new AuthServiceError(
          400,
          "PARSE_ERROR",
          err instanceof Error ? err.message : "Unable to parse the uploaded roster file."
        )
      );
    }
  };
  router.post("/admin/students/import/validate", requireAuth, (req, res, next) => {
    void handleImport(req, res, next, false);
  });
  router.post("/admin/students/import/commit", requireAuth, (req, res, next) => {
    void handleImport(req, res, next, true);
  });
  router.get("/admin/audit-logs", requireAuth, (req, res, next) => {
    try {
      const schoolId = typeof req.query.schoolId === "string" ? req.query.schoolId : req.authUser.schoolId;
      res.json({ logs: service.listAuditLogs(req.authUser, schoolId) });
    } catch (err) {
      next(err);
    }
  });
  router.use((err, _req, res, _next) => {
    if (err instanceof AuthServiceError) {
      res.status(err.statusCode).json({
        error: err.message,
        code: err.code
      });
      return;
    }
    res.status(500).json({
      error: "An unexpected authentication service error occurred.",
      code: "INTERNAL_ERROR"
    });
  });
  return { router, service };
}
function createExpressApp(options) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "8mb" }));
  const { router, service } = createApiRouter(options);
  app.use("/api", router);
  return { app, service };
}

// server.ts
var PORT = Number(process.env.PORT || 3e3);
var isProd = process.env.NODE_ENV === "production";
async function startServer() {
  const { app } = createExpressApp();
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const candidateDist = path.resolve(import.meta.dirname, "dist");
    const distDir = fs.existsSync(candidateDist) ? candidateDist : path.resolve(import.meta.dirname, "../dist");
    app.use(express2.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`VDA Connect server running on http://localhost:${PORT}`);
  });
}
startServer().catch((err) => {
  console.error("Failed to start VDA Connect server:", err);
  process.exit(1);
});
