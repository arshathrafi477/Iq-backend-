// ─────────────────────────────────────────────
//  AttendIQ Backend — Node.js + Express + Neon DB
// ─────────────────────────────────────────────
require("dotenv").config();
const express = require("express");
const cors = require("cors");
const { Pool } = require("pg");

const app = express();
const PORT = process.env.PORT || 3000;

// ── Middleware ────────────────────────────────
app.use(cors());
app.use(express.json());

// ── Neon DB Connection ────────────────────────
// Neon uses standard PostgreSQL — just paste your
// connection string in .env as DATABASE_URL
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false, // Required for Neon (hosted Postgres)
  },
});

// ── Auto-create table on startup ──────────────
async function initDB() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS students (
        id          SERIAL PRIMARY KEY,
        student_no  TEXT UNIQUE NOT NULL,
        name        TEXT NOT NULL,
        email       TEXT UNIQUE NOT NULL,
        attendance  NUMERIC(5,2) NOT NULL,
        cgpa        NUMERIC(4,2) NOT NULL,
        fees        NUMERIC(5,2) NOT NULL,
        percentage  NUMERIC(5,2) NOT NULL,
        created_at  TIMESTAMP DEFAULT NOW()
      );
    `);
    console.log("✅ DB ready — students table exists");
  } catch (err) {
    console.error("❌ DB init error:", err.message);
    process.exit(1);
  }
}

// ── Helper: generate student number ──────────
function generateStudentNo() {
  const year = new Date().getFullYear().toString().slice(-2);
  const rand = Math.floor(10000 + Math.random() * 90000);
  return `STU${year}${rand}`;
}

// ══════════════════════════════════════════════
//  ROUTES
// ══════════════════════════════════════════════

// GET /           — Health check
app.get("/", (req, res) => {
  res.json({
    status: "ok",
    app: "AttendIQ API",
    version: "1.0.0",
    endpoints: {
      "GET  /students":           "List all students",
      "GET  /students/:id":       "Get student by ID",
      "POST /students":           "Add a new student",
      "PUT  /students/:id":       "Update a student",
      "DELETE /students/:id":     "Delete a student",
    },
  });
});

// ── GET /students — fetch all ─────────────────
app.get("/students", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT * FROM students ORDER BY created_at DESC"
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch students" });
  }
});

// ── GET /students/:id ─────────────────────────
app.get("/students/:id", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT * FROM students WHERE id = $1",
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Student not found" });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch student" });
  }
});

// ── POST /students — add new student ─────────
app.post("/students", async (req, res) => {
  const { name, email, attendance, cgpa, fees, percentage } = req.body;

  // Validate all required fields
  if (!name || !email || attendance == null || cgpa == null || fees == null || percentage == null) {
    return res.status(400).json({ error: "All fields are required: name, email, attendance, cgpa, fees, percentage" });
  }

  // Validate ranges
  if (attendance < 0 || attendance > 100) return res.status(400).json({ error: "Attendance must be 0–100" });
  if (cgpa < 0 || cgpa > 10)             return res.status(400).json({ error: "CGPA must be 0–10" });
  if (fees < 0 || fees > 100)            return res.status(400).json({ error: "Fees must be 0–100" });
  if (percentage < 0 || percentage > 100) return res.status(400).json({ error: "Percentage must be 0–100" });

  // Generate a unique student number (retry on collision)
  let student_no, inserted;
  for (let attempt = 0; attempt < 5; attempt++) {
    student_no = generateStudentNo();
    try {
      inserted = await pool.query(
        `INSERT INTO students (student_no, name, email, attendance, cgpa, fees, percentage)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [student_no, name.trim(), email.trim().toLowerCase(), attendance, cgpa, fees, percentage]
      );
      break; // success — exit retry loop
    } catch (err) {
      if (err.code === "23505" && err.constraint === "students_student_no_key") {
        continue; // student_no collision — retry
      }
      if (err.code === "23505" && err.constraint === "students_email_key") {
        return res.status(409).json({ error: "A student with this email already exists" });
      }
      throw err;
    }
  }

  if (!inserted) {
    return res.status(500).json({ error: "Could not generate a unique student number" });
  }

  console.log(`➕ Student added: ${name} (${student_no})`);
  res.status(201).json(inserted.rows[0]);
});

// ── PUT /students/:id — update student ────────
app.put("/students/:id", async (req, res) => {
  const { name, email, attendance, cgpa, fees, percentage } = req.body;
  const { id } = req.params;

  try {
    // Build dynamic update (only update fields that were sent)
    const fields = [];
    const values = [];
    let i = 1;

    if (name       !== undefined) { fields.push(`name = $${i++}`);       values.push(name); }
    if (email      !== undefined) { fields.push(`email = $${i++}`);      values.push(email.trim().toLowerCase()); }
    if (attendance !== undefined) { fields.push(`attendance = $${i++}`); values.push(attendance); }
    if (cgpa       !== undefined) { fields.push(`cgpa = $${i++}`);       values.push(cgpa); }
    if (fees       !== undefined) { fields.push(`fees = $${i++}`);       values.push(fees); }
    if (percentage !== undefined) { fields.push(`percentage = $${i++}`); values.push(percentage); }

    if (fields.length === 0) {
      return res.status(400).json({ error: "No fields to update" });
    }

    values.push(id);
    const result = await pool.query(
      `UPDATE students SET ${fields.join(", ")} WHERE id = $${i} RETURNING *`,
      values
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Student not found" });
    }

    console.log(`✏️  Student updated: ID ${id}`);
    res.json(result.rows[0]);
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "Email already in use by another student" });
    }
    console.error(err);
    res.status(500).json({ error: "Failed to update student" });
  }
});

// ── DELETE /students/:id ──────────────────────
app.delete("/students/:id", async (req, res) => {
  try {
    const result = await pool.query(
      "DELETE FROM students WHERE id = $1 RETURNING *",
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Student not found" });
    }
    console.log(`🗑️  Student deleted: ID ${req.params.id}`);
    res.json({ message: "Student deleted successfully", student: result.rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to delete student" });
  }
});

// ── 404 catch-all ─────────────────────────────
app.use((req, res) => {
  res.status(404).json({ error: `Route ${req.method} ${req.path} not found` });
});

// ── Start server ──────────────────────────────
initDB().then(() => {
  app.listen(PORT, () => {
    console.log(`🚀 AttendIQ API running at http://localhost:${PORT}`);
    console.log(`   Connected to Neon DB ✅`);
  });
});
