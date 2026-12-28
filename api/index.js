import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import { db } from '../lib/db.js';
import { startSession, endSession, requireAuth } from '../lib/auth.js';
import { validatePatient, validateVisit, isIsoDate } from '../lib/validate.js';
import { patientsWorkbook } from '../lib/export.js';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '20kb' }));
app.use(cookieParser());
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// Compared against when the user ID doesn't exist, so both cases take the same time.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

const PATIENT_COLUMNS = (sql) => sql`
  id,
  to_char(visit_date, 'YYYY-MM-DD') AS "visitDate",
  patient_name AS "patientName",
  gender,
  mobile,
  address,
  remarks,
  created_by AS "createdBy"
`;

/* ---------- Session ---------- */

app.post('/api/login', async (req, res) => {
  const userId = typeof req.body?.userId === 'string' ? req.body.userId.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!userId || !password) {
    return res.status(400).json({ error: 'Enter your user ID and password.' });
  }

  const sql = db();
  const [user] = await sql`
    SELECT user_id, full_name, password_hash FROM staff_users
    WHERE user_id = ${userId} AND active
  `;
  const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) {
    return res.status(401).json({ error: 'That user ID and password don’t match. Check both and try again.' });
  }

  const session = { userId: user.user_id, name: user.full_name };
  startSession(res, session);
  res.json(session);
});

app.post('/api/logout', (req, res) => {
  endSession(res);
  res.status(204).end();
});

app.get('/api/me', requireAuth, (req, res) => {
  res.json(req.user);
});

/* ---------- Patients ---------- */

const VISIT_COLUMNS = (sql) => sql`
  id,
  patient_id AS "patientId",
  to_char(visit_date, 'YYYY-MM-DD') AS "visitDate",
  notes,
  created_by AS "createdBy",
  created_at AS "createdAt",
  updated_by AS "updatedBy",
  updated_at AS "updatedAt"
`;

/** The dashboard's name and date filters, cleaned up from the query string. */
function patientFilters(query) {
  const rawName = typeof query.name === 'string' ? query.name.trim().slice(0, 120) : '';
  // Treat % and _ as plain characters, not wildcards
  const name = rawName ? '%' + rawName.replace(/[\\%_]/g, '\\$&') + '%' : null;
  let from = isIsoDate(query.from) ? query.from : null;
  let to = isIsoDate(query.to) ? query.to : null;
  if (from && to && from > to) [from, to] = [to, from];
  return { name, from, to };
}

/* Patients with their visit summary, newest visit first. A date range keeps
   the patients who had at least one visit inside it. */
function listPatients(sql, { name, from, to }, limit) {
  return sql`
    SELECT p.id,
           p.patient_name AS "patientName",
           p.gender, p.mobile, p.address, p.remarks,
           to_char(v.first_visit, 'YYYY-MM-DD') AS "firstVisit",
           to_char(v.last_visit, 'YYYY-MM-DD') AS "lastVisit",
           COALESCE(v.visit_count, 0) AS "visitCount"
    FROM patients p
    LEFT JOIN (
      SELECT patient_id, MIN(visit_date) AS first_visit, MAX(visit_date) AS last_visit,
             COUNT(*)::int AS visit_count
      FROM visits GROUP BY patient_id
    ) v ON v.patient_id = p.id
    WHERE (${name}::text IS NULL OR p.patient_name ILIKE ${name})
      AND ((${from}::date IS NULL AND ${to}::date IS NULL) OR EXISTS (
        SELECT 1 FROM visits x
        WHERE x.patient_id = p.id
          AND (${from}::date IS NULL OR x.visit_date >= ${from}::date)
          AND (${to}::date IS NULL OR x.visit_date <= ${to}::date)
      ))
    ORDER BY v.last_visit DESC NULLS LAST, p.id DESC
    LIMIT ${limit}
  `;
}

// Registration and visit numbers are positive integers; anything else can't match a record.
const idParam = (req) => (/^[1-9]\d{0,8}$/.test(req.params.id) ? Number(req.params.id) : null);

const NO_SUCH_PATIENT = { error: 'That patient isn’t in the register. It may have been removed.' };
const NO_SUCH_VISIT = { error: 'That visit isn’t in the register.' };

app.get('/api/patients/next-reg-no', requireAuth, async (req, res) => {
  const sql = db();
  const [row] = await sql`SELECT COALESCE(MAX(id), 0) + 1 AS next FROM patients`;
  res.json({ next: Number(row.next) });
});

// Patients already registered with a mobile number, to catch a returning patient
// before they are entered a second time
app.get('/api/patients/lookup', requireAuth, async (req, res) => {
  const mobile = typeof req.query.mobile === 'string' ? req.query.mobile : '';
  if (!/^[6-9]\d{9}$/.test(mobile)) return res.json([]);

  const sql = db();
  const rows = await sql`
    SELECT id, patient_name AS "patientName", gender
    FROM patients WHERE mobile = ${mobile}
    ORDER BY id LIMIT 10
  `;
  res.json(rows);
});

// The patients the dashboard shows for these filters (without its row limit),
// with every visit of those patients on a second sheet
app.get('/api/patients/export.xlsx', requireAuth, async (req, res) => {
  const sql = db();
  const patients = await listPatients(sql, patientFilters(req.query), null);
  const ids = patients.map((p) => p.id);
  const visits = ids.length ? await sql`
    SELECT v.patient_id AS "patientId", p.patient_name AS "patientName",
           to_char(v.visit_date, 'YYYY-MM-DD') AS "visitDate", v.notes,
           v.created_by AS "createdBy"
    FROM visits v JOIN patients p ON p.id = v.patient_id
    WHERE v.patient_id = ANY(${ids}::int[])
    ORDER BY v.visit_date DESC, v.id DESC
  ` : [];

  const file = await patientsWorkbook(patients, visits);
  res.set({
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': 'attachment; filename="patients.xlsx"',
  });
  res.send(file);
});

app.post('/api/patients', requireAuth, async (req, res) => {
  const { data, errors } = validatePatient(req.body);
  if (errors) {
    return res.status(400).json({ error: 'Some details need fixing.', fields: errors });
  }

  // The patient and their first visit are saved together, or not at all
  const sql = db();
  const [patient] = await sql`
    WITH p AS (
      INSERT INTO patients (visit_date, patient_name, gender, mobile, address, remarks, created_by)
      VALUES (${data.visitDate}, ${data.patientName}, ${data.gender}, ${data.mobile},
              ${data.address}, ${data.remarks}, ${req.user.userId})
      RETURNING *
    ), v AS (
      INSERT INTO visits (patient_id, visit_date, created_by)
      SELECT id, visit_date, created_by FROM p
    )
    SELECT ${PATIENT_COLUMNS(sql)} FROM p
  `;
  res.status(201).json(patient);
});

app.get('/api/patients', requireAuth, async (req, res) => {
  const sql = db();
  res.json(await listPatients(sql, patientFilters(req.query), 2000));
});

// One patient with their full visit history, newest visit first
app.get('/api/patients/:id', requireAuth, async (req, res) => {
  const id = idParam(req);
  if (!id) return res.status(404).json(NO_SUCH_PATIENT);

  const sql = db();
  const [[patient], visits] = await Promise.all([
    sql`SELECT ${PATIENT_COLUMNS(sql)} FROM patients WHERE id = ${id}`,
    sql`SELECT ${VISIT_COLUMNS(sql)} FROM visits WHERE patient_id = ${id} ORDER BY visit_date DESC, id DESC`,
  ]);
  if (!patient) return res.status(404).json(NO_SUCH_PATIENT);
  res.json({ ...patient, visits });
});

// Changes the patient's own details. Visit dates belong to the visits.
app.put('/api/patients/:id', requireAuth, async (req, res) => {
  const id = idParam(req);
  if (!id) return res.status(404).json(NO_SUCH_PATIENT);

  const { data, errors } = validatePatient(req.body, { withDate: false });
  if (errors) {
    return res.status(400).json({ error: 'Some details need fixing.', fields: errors });
  }

  const sql = db();
  const [patient] = await sql`
    UPDATE patients
    SET patient_name = ${data.patientName}, gender = ${data.gender},
        mobile = ${data.mobile}, address = ${data.address}, remarks = ${data.remarks},
        updated_by = ${req.user.userId}, updated_at = now()
    WHERE id = ${id}
    RETURNING ${PATIENT_COLUMNS(sql)}
  `;
  if (!patient) return res.status(404).json(NO_SUCH_PATIENT);
  res.json(patient);
});

/* ---------- Visits ---------- */

app.post('/api/patients/:id/visits', requireAuth, async (req, res) => {
  const id = idParam(req);
  if (!id) return res.status(404).json(NO_SUCH_PATIENT);

  const { data, errors } = validateVisit(req.body);
  if (errors) {
    return res.status(400).json({ error: 'Some details need fixing.', fields: errors });
  }

  const sql = db();
  const [visit] = await sql`
    INSERT INTO visits (patient_id, visit_date, notes, created_by)
    SELECT id, ${data.visitDate}::date, ${data.notes}, ${req.user.userId}
    FROM patients WHERE id = ${id}
    RETURNING ${VISIT_COLUMNS(sql)}
  `;
  if (!visit) return res.status(404).json(NO_SUCH_PATIENT);
  res.status(201).json(visit);
});

// Visits can be corrected but never deleted
app.put('/api/visits/:id', requireAuth, async (req, res) => {
  const id = idParam(req);
  if (!id) return res.status(404).json(NO_SUCH_VISIT);

  const { data, errors } = validateVisit(req.body);
  if (errors) {
    return res.status(400).json({ error: 'Some details need fixing.', fields: errors });
  }

  const sql = db();
  const [visit] = await sql`
    UPDATE visits
    SET visit_date = ${data.visitDate}, notes = ${data.notes},
        updated_by = ${req.user.userId}, updated_at = now()
    WHERE id = ${id}
    RETURNING ${VISIT_COLUMNS(sql)}
  `;
  if (!visit) return res.status(404).json(NO_SUCH_VISIT);
  res.json(visit);
});

/* ---------- Errors ---------- */

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found.' });
});

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Something went wrong on the server. Try again in a moment.' });
});

export default app;
