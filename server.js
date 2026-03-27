const express = require("express");
const cors = require("cors");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const { MongoClient } = require("mongodb");
require("dotenv").config();

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || "very_secret_key_change_me";
const MAX_FILE_SIZE_MB = Number(process.env.MAX_FILE_SIZE_MB || 10);
const STORAGE_MODE = String(process.env.STORAGE_MODE || "json").trim().toLowerCase();
const MONGO_URI = String(process.env.MONGO_URI || "").trim();
const USE_MONGO = STORAGE_MODE === "mongo" || STORAGE_MODE === "mongodb";

function getMongoDbName(uri) {
  try {
    const parsed = new URL(uri);
    const fromPath = (parsed.pathname || "").replace(/^\//, "");
    return fromPath || "lms_mvp";
  } catch {
    return "lms_mvp";
  }
}

const MONGO_DB_NAME = process.env.MONGO_DB_NAME || getMongoDbName(MONGO_URI);

const app = express();
app.use(cors());
app.use(express.json());
app.use("/uploads", express.static(path.join(__dirname, "uploads")));
app.use(express.static(path.join(__dirname, "public")));

const dataPath = path.join(__dirname, "data", "lms.json");
const emptyDb = {
  users: [],
  courses: [],
  groups: [],
  themes: [],
  categories: [],
  assignments: [],
  tests: [],
  questions: [],
  answers: [],
  submissions: [],
  test_answers: [],
  activity_log: [],
  counters: {
    users: 1,
    courses: 1,
    groups: 1,
    themes: 1,
    categories: 1,
    assignments: 1,
    tests: 1,
    questions: 1,
    answers: 1,
    submissions: 1,
    test_answers: 1,
    activity_log: 1,
  },
};

function cloneEmptyDb() {
  return JSON.parse(JSON.stringify(emptyDb));
}

function normalizeDb(parsed) {
  const source = parsed && parsed.data ? parsed.data : parsed;
  return {
    ...cloneEmptyDb(),
    ...(source || {}),
    counters: { ...emptyDb.counters, ...((source && source.counters) || {}) },
  };
}

function loadDbFromJsonBackup() {
  const dataDirPath = path.dirname(dataPath);
  if (!fs.existsSync(dataDirPath)) {
    fs.mkdirSync(dataDirPath, { recursive: true });
  }

  if (!fs.existsSync(dataPath)) {
    fs.writeFileSync(dataPath, JSON.stringify(cloneEmptyDb(), null, 2), "utf8");
    return cloneEmptyDb();
  }

  const parsed = JSON.parse(fs.readFileSync(dataPath, "utf8"));
  return normalizeDb(parsed);
}

let db = cloneEmptyDb();
let mongoClient;
let appStateCollection;

function ensureRuntimeDirs() {
  const uploadsDirPath = path.join(__dirname, "uploads");
  if (!fs.existsSync(uploadsDirPath)) {
    fs.mkdirSync(uploadsDirPath, { recursive: true });
  }
}

async function loadDbFromMongo() {
  mongoClient = new MongoClient(MONGO_URI);
  await mongoClient.connect();
  const mongoDb = mongoClient.db(MONGO_DB_NAME);
  appStateCollection = mongoDb.collection("app_state");

  const existingState = await appStateCollection.findOne({ _id: "main" });
  if (existingState) {
    db = normalizeDb(existingState);
    return;
  }

  db = loadDbFromJsonBackup();
  await appStateCollection.replaceOne(
    { _id: "main" },
    { _id: "main", data: db, updated_at: new Date().toISOString() },
    { upsert: true }
  );
}

async function initStorage() {
  if (!USE_MONGO) {
    db = loadDbFromJsonBackup();
    appStateCollection = null;
    console.log("Storage mode: JSON file (MongoDB disabled)");
    return;
  }

  if (!MONGO_URI) {
    console.warn("Storage mode is MongoDB, but MONGO_URI is empty. Switching to JSON file mode.");
    db = loadDbFromJsonBackup();
    appStateCollection = null;
    return;
  }

  try {
    await loadDbFromMongo();
    console.log(`Storage mode: MongoDB (${MONGO_URI}/${MONGO_DB_NAME})`);
  } catch (error) {
    console.warn("MongoDB connection failed, switching to JSON file mode.");
    console.warn(error.message);
    db = loadDbFromJsonBackup();
    appStateCollection = null;
  }
}

function saveDb() {
  fs.writeFileSync(dataPath, JSON.stringify(db, null, 2), "utf8");
  if (!appStateCollection) return;

  appStateCollection
    .replaceOne(
      { _id: "main" },
      { _id: "main", data: db, updated_at: new Date().toISOString() },
      { upsert: true }
    )
    .catch((error) => {
      console.error("MongoDB save error:", error.message);
    });
}

function nextId(table) {
  const id = db.counters[table] || 1;
  db.counters[table] = id + 1;
  return id;
}

function insert(table, payload) {
  const row = { id: nextId(table), ...payload };
  db[table].push(row);
  return row;
}

function logAction(userId, action) {
  insert("activity_log", {
    user_id: userId || null,
    action,
    created_at: new Date().toISOString(),
  });
}

function seedData() {
  if (db.users.length > 0) return;

  const now = new Date().toISOString();
  const adminHash = bcrypt.hashSync("admin123", 10);
  const studentHash = bcrypt.hashSync("student123", 10);

  const course = insert("courses", {
    title: "Введение в программирование",
    description: "Базовый курс по JS",
    created_at: now,
  });

  const group = insert("groups", {
    name: "ПИ-101",
    course_id: course.id,
  });

  const theme = insert("themes", {
    course_id: course.id,
    title: "Основы JavaScript",
    description: "Переменные, условия, циклы",
  });

  const category = insert("categories", { name: "Лабораторная" });

  const testAssignment = insert("assignments", {
    theme_id: theme.id,
    target_group_id: group.id,
    type: "TEST",
    category_id: category.id,
    title: "Тест по переменным",
    description: "Проверьте знания по let/const",
    start_at: now,
    deadline: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    max_score: 100,
    task_file_path: null,
  });

  insert("assignments", {
    theme_id: theme.id,
    target_group_id: group.id,
    type: "DOCUMENT",
    category_id: category.id,
    title: "Практическая работа 1",
    description: "Подготовьте отчет в PDF",
    start_at: now,
    deadline: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString(),
    max_score: 100,
    task_file_path: null,
  });

  const test = insert("tests", { assignment_id: testAssignment.id });

  const q1 = insert("questions", {
    test_id: test.id,
    text: "Как объявить переменную, которую нельзя переопределить?",
    image: null,
  });

  insert("answers", { question_id: q1.id, text: "var", is_correct: 0 });
  insert("answers", { question_id: q1.id, text: "const", is_correct: 1 });
  insert("answers", { question_id: q1.id, text: "let", is_correct: 0 });

  const q2 = insert("questions", {
    test_id: test.id,
    text: "Какие объявления имеют блочную область видимости?",
    image: null,
  });

  insert("answers", { question_id: q2.id, text: "let", is_correct: 1 });
  insert("answers", { question_id: q2.id, text: "const", is_correct: 1 });
  insert("answers", { question_id: q2.id, text: "var", is_correct: 0 });

  const admin = insert("users", {
    name: "Администратор",
    email: "admin@lms.local",
    password_hash: adminHash,
    role: "ADMIN",
    group_id: null,
    last_login: now,
  });

  insert("users", {
    name: "Студент",
    email: "student@lms.local",
    password_hash: studentHash,
    role: "STUDENT",
    group_id: group.id,
    last_login: now,
  });

  logAction(admin.id, "Начальные данные LMS созданы");
  saveDb();
}

function auth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Требуется авторизация" });
  }

  try {
    req.user = jwt.verify(authHeader.slice(7), JWT_SECRET);
    return next();
  } catch {
    return res.status(401).json({ error: "Неверный токен" });
  }
}

function role(requiredRole) {
  return (req, res, next) => {
    if (req.user.role !== requiredRole) return res.status(403).json({ error: "Недостаточно прав" });
    return next();
  };
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || "").trim().toLowerCase());
}

function computeStatus(startAt, deadline, submission) {
  if (submission) {
    if (submission.status === "REOPENED") return "не начато";
    if (submission.status === "SUBMITTED") return "выполнено";
    if (submission.status === "IN_PROGRESS") return "в процессе";
  }

  const now = Date.now();
  if (startAt && now < new Date(startAt).getTime()) return "не начато";
  if (deadline && now > new Date(deadline).getTime()) return "просрочено";
  return "в процессе";
}

function escapeCsvValue(value) {
  const raw = value == null ? "" : String(value);
  if (/[",\n\r]/.test(raw)) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, path.join(__dirname, "uploads")),
  filename: (_, file, cb) => {
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
    cb(null, `${Date.now()}-${safeName}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE_MB * 1024 * 1024 },
});

app.post("/api/auth/login", (req, res) => {
  const { email, password } = req.body;
  const user = db.users.find((u) => u.email === email);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: "Неверный email или пароль" });
  }

  user.last_login = new Date().toISOString();
  const token = jwt.sign({ id: user.id, role: user.role, name: user.name }, JWT_SECRET, { expiresIn: "12h" });
  logAction(user.id, "Успешный вход");
  saveDb();

  return res.json({ token, role: user.role, name: user.name });
});

app.get("/api/public/groups", (_, res) => {
  const groups = db.groups
    .map((g) => {
      const course = db.courses.find((c) => c.id === g.course_id);
      return {
        id: g.id,
        name: g.name,
        course_id: g.course_id,
        course_title: course ? course.title : "",
      };
    })
    .sort((a, b) => a.course_title.localeCompare(b.course_title, "ru") || a.name.localeCompare(b.name, "ru"));

  return res.json(groups);
});

app.post("/api/auth/register", (req, res) => {
  const { name, email, password, groupName } = req.body;

  const normalizedName = String(name || "").trim();
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const normalizedGroupName = String(groupName || "").trim();

  if (normalizedName.length < 2) {
    return res.status(400).json({ error: "Имя должно содержать минимум 2 символа" });
  }

  if (!isValidEmail(normalizedEmail)) {
    return res.status(400).json({ error: "Некорректный email" });
  }

  if (String(password || "").length < 8) {
    return res.status(400).json({ error: "Пароль должен содержать минимум 8 символов" });
  }

  if (normalizedGroupName.length < 2) {
    return res.status(400).json({ error: "Название группы должно содержать минимум 2 символа" });
  }

  if (db.users.some((u) => u.email.toLowerCase() === normalizedEmail)) {
    return res.status(409).json({ error: "Пользователь с таким email уже существует" });
  }

  let group = db.groups.find((g) => g.name.trim().toLowerCase() === normalizedGroupName.toLowerCase());
  if (!group) {
    group = insert("groups", {
      name: normalizedGroupName,
      course_id: null,
    });
  }

  const user = insert("users", {
    name: normalizedName,
    email: normalizedEmail,
    password_hash: bcrypt.hashSync(password, 10),
    role: "STUDENT",
    group_id: group.id,
    last_login: new Date().toISOString(),
  });

  const token = jwt.sign({ id: user.id, role: user.role, name: user.name }, JWT_SECRET, { expiresIn: "12h" });
  logAction(user.id, "Регистрация нового студента");
  saveDb();

  return res.status(201).json({ token, role: user.role, name: user.name });
});

app.get("/api/me", auth, (req, res) => {
  const user = db.users.find((u) => u.id === req.user.id);
  if (!user) return res.status(404).json({ error: "Пользователь не найден" });
  const { password_hash, ...safe } = user;
  return res.json(safe);
});

app.get("/api/categories", auth, (_, res) => {
  return res.json([...db.categories].sort((a, b) => b.id - a.id));
});

app.post("/api/categories", auth, role("ADMIN"), (req, res) => {
  const { name } = req.body;
  if (!name) return res.status(400).json({ error: "Имя категории обязательно" });
  if (db.categories.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
    return res.status(400).json({ error: "Категория уже существует" });
  }

  const created = insert("categories", { name });
  logAction(req.user.id, `Создана категория: ${name}`);
  saveDb();
  return res.status(201).json(created);
});

app.patch("/api/categories/:id", auth, role("ADMIN"), (req, res) => {
  const row = db.categories.find((c) => c.id === Number(req.params.id));
  if (!row) return res.status(404).json({ error: "Категория не найдена" });
  row.name = req.body.name;
  logAction(req.user.id, `Изменена категория #${row.id}`);
  saveDb();
  return res.json({ ok: true });
});

app.delete("/api/categories/:id", auth, role("ADMIN"), (req, res) => {
  const id = Number(req.params.id);
  db.categories = db.categories.filter((c) => c.id !== id);
  logAction(req.user.id, `Удалена категория #${id}`);
  saveDb();
  return res.json({ ok: true });
});

app.get("/api/courses", auth, (_, res) => {
  return res.json([...db.courses].sort((a, b) => b.id - a.id));
});

app.post("/api/courses", auth, role("ADMIN"), (req, res) => {
  const { title, description, groupName, existingGroupId } = req.body;
  if (!title) return res.status(400).json({ error: "Нужен title" });

  const normalizedGroupName = String(groupName || "").trim();
  const parsedExistingGroupId = Number(existingGroupId);

  const course = insert("courses", {
    title,
    description: description || "",
    created_at: new Date().toISOString(),
  });

  let group;

  if (!Number.isNaN(parsedExistingGroupId) && parsedExistingGroupId > 0) {
    group = db.groups.find((g) => g.id === parsedExistingGroupId);
    if (!group) return res.status(400).json({ error: "Выбранная группа не найдена" });
    if (group.course_id) return res.status(400).json({ error: "Выбранная группа уже привязана к курсу" });
    group.course_id = course.id;
  } else {
    if (normalizedGroupName.length < 2) {
      return res.status(400).json({ error: "Укажите существующую группу или введите новую (минимум 2 символа)" });
    }

    const duplicate = db.groups.find(
      (g) => g.name.trim().toLowerCase() === normalizedGroupName.toLowerCase() && g.course_id === course.id
    );
    if (duplicate) {
      return res.status(400).json({ error: "Такая группа уже есть в этом курсе" });
    }

    group = insert("groups", {
      name: normalizedGroupName,
      course_id: course.id,
    });
  }

  logAction(req.user.id, `Создан курс ${title}`);
  saveDb();
  return res.status(201).json({ courseId: course.id, groupId: group.id });
});

app.patch("/api/courses/:id", auth, role("ADMIN"), (req, res) => {
  const row = db.courses.find((c) => c.id === Number(req.params.id));
  if (!row) return res.status(404).json({ error: "Курс не найден" });

  const title = String(req.body.title || "").trim();
  if (title.length < 2) {
    return res.status(400).json({ error: "Название курса должно содержать минимум 2 символа" });
  }

  row.title = title;
  row.description = String(req.body.description || "").trim();
  logAction(req.user.id, `Изменен курс #${row.id}`);
  saveDb();
  return res.json({ ok: true });
});

app.delete("/api/courses/:id", auth, role("ADMIN"), (req, res) => {
  const id = Number(req.params.id);
  db.courses = db.courses.filter((c) => c.id !== id);
  const courseGroups = db.groups.filter((g) => g.course_id === id).map((g) => g.id);
  db.groups = db.groups.filter((g) => g.course_id !== id);
  const courseThemes = db.themes.filter((t) => t.course_id === id).map((t) => t.id);
  db.themes = db.themes.filter((t) => t.course_id !== id);
  db.assignments = db.assignments.filter((a) => !courseThemes.includes(a.theme_id) && !courseGroups.includes(a.target_group_id));
  logAction(req.user.id, `Удален курс #${id}`);
  saveDb();
  return res.json({ ok: true });
});

app.get("/api/themes", auth, (req, res) => {
  const courseId = Number(req.query.courseId);
  if (!courseId) return res.status(400).json({ error: "courseId обязателен" });
  return res.json(db.themes.filter((t) => t.course_id === courseId).sort((a, b) => b.id - a.id));
});

app.post("/api/themes", auth, role("ADMIN"), (req, res) => {
  const { courseId, title, description } = req.body;
  if (!courseId || !title) return res.status(400).json({ error: "Нужны courseId и title" });

  const created = insert("themes", {
    course_id: Number(courseId),
    title,
    description: description || "",
  });

  logAction(req.user.id, `Создана тема ${title}`);
  saveDb();
  return res.status(201).json(created);
});

app.patch("/api/themes/:id", auth, role("ADMIN"), (req, res) => {
  const row = db.themes.find((t) => t.id === Number(req.params.id));
  if (!row) return res.status(404).json({ error: "Тема не найдена" });

  const title = String(req.body.title || "").trim();
  if (title.length < 2) {
    return res.status(400).json({ error: "Название темы должно содержать минимум 2 символа" });
  }

  row.title = title;
  row.description = String(req.body.description || "").trim();
  logAction(req.user.id, `Изменена тема #${row.id}`);
  saveDb();
  return res.json({ ok: true });
});

app.delete("/api/themes/:id", auth, role("ADMIN"), (req, res) => {
  const id = Number(req.params.id);
  db.themes = db.themes.filter((t) => t.id !== id);
  db.assignments = db.assignments.filter((a) => a.theme_id !== id);
  logAction(req.user.id, `Удалена тема #${id}`);
  saveDb();
  return res.json({ ok: true });
});

app.get("/api/groups", auth, (_, res) => {
  return res.json([...db.groups].sort((a, b) => b.id - a.id));
});

app.post("/api/assignments", auth, role("ADMIN"), upload.single("taskFile"), (req, res) => {
  const {
    themeId,
    targetGroupId,
    type,
    categoryId,
    title,
    description,
    startAt,
    deadline,
    maxScore,
    questions,
  } = req.body;

  if (!themeId || !targetGroupId || !type || !title) {
    return res.status(400).json({ error: "Отсутствуют обязательные поля" });
  }

  if (!["TEST", "DOCUMENT"].includes(type)) {
    return res.status(400).json({ error: "type должен быть TEST или DOCUMENT" });
  }

  const theme = db.themes.find((t) => t.id === Number(themeId));
  if (!theme) {
    return res.status(400).json({ error: "Тема не найдена" });
  }

  const group = db.groups.find((g) => g.id === Number(targetGroupId));
  if (!group) {
    return res.status(400).json({ error: "Группа не найдена" });
  }

  if (theme.course_id !== group.course_id) {
    return res.status(400).json({ error: "Тема и группа должны относиться к одному курсу" });
  }

  const parsedMaxScore = Number(maxScore || 100);
  if (parsedMaxScore < 1 || parsedMaxScore > 100) {
    return res.status(400).json({ error: "maxScore должен быть 1..100" });
  }

  const assignment = insert("assignments", {
    theme_id: Number(themeId),
    target_group_id: Number(targetGroupId),
    type,
    category_id: categoryId ? Number(categoryId) : null,
    title,
    description: description || "",
    start_at: startAt || null,
    deadline: deadline || null,
    max_score: parsedMaxScore,
    task_file_path: req.file ? req.file.filename : null,
  });

  if (type === "TEST") {
    const test = insert("tests", { assignment_id: assignment.id });
    let parsedQuestions = [];
    try {
      parsedQuestions = questions ? JSON.parse(questions) : [];
    } catch {
      return res.status(400).json({ error: "Некорректный JSON в поле вопросов теста" });
    }

    if (!Array.isArray(parsedQuestions) || parsedQuestions.length === 0) {
      return res.status(400).json({ error: "Для TEST нужно передать минимум 1 вопрос" });
    }

    for (const question of parsedQuestions) {
      if (!question || !question.text || !Array.isArray(question.answers) || question.answers.length < 2) {
        return res.status(400).json({ error: "Каждый вопрос должен иметь текст и минимум 2 варианта ответа" });
      }

      if (!question.answers.some((a) => a && a.isCorrect)) {
        return res.status(400).json({ error: "В каждом вопросе должен быть минимум 1 правильный ответ" });
      }

      const q = insert("questions", {
        test_id: test.id,
        text: question.text,
        image: question.image || null,
      });

      for (const answer of question.answers || []) {
        insert("answers", {
          question_id: q.id,
          text: answer.text,
          is_correct: answer.isCorrect ? 1 : 0,
        });
      }
    }
  }

  logAction(req.user.id, `Создано задание #${assignment.id} (${type})`);
  saveDb();
  return res.status(201).json({ id: assignment.id });
});

app.get("/api/student/courses", auth, role("STUDENT"), (req, res) => {
  const user = db.users.find((u) => u.id === req.user.id);
  if (!user) return res.status(404).json({ error: "Пользователь не найден" });

  const courses = db.courses.filter((c) => db.groups.some((g) => g.id === user.group_id && g.course_id === c.id));

  const payload = courses.map((course) => {
    const themes = db.themes.filter((t) => t.course_id === course.id);

    const themesData = themes.map((theme) => {
      const assignments = db.assignments
        .filter((a) => a.theme_id === theme.id && a.target_group_id === user.group_id)
        .sort((a, b) => {
          const ad = a.deadline ? new Date(a.deadline).getTime() : Number.MAX_SAFE_INTEGER;
          const bd = b.deadline ? new Date(b.deadline).getTime() : Number.MAX_SAFE_INTEGER;
          return ad - bd;
        })
        .map((assignment) => {
          const latest = db.submissions
            .filter((s) => s.student_id === user.id && s.assignment_id === assignment.id)
            .sort((a, b) => b.attempt_no - a.attempt_no)[0];

          const category = db.categories.find((c) => c.id === assignment.category_id);

          return {
            ...assignment,
            category_name: category ? category.name : null,
            latestSubmission: latest || null,
            status: computeStatus(assignment.start_at, assignment.deadline, latest),
          };
        });

      return { ...theme, assignments };
    });

    return { ...course, themes: themesData };
  });

  return res.json({ groupId: user.group_id, courses: payload });
});

app.get("/api/tests/:assignmentId", auth, role("STUDENT"), (req, res) => {
  const assignmentId = Number(req.params.assignmentId);
  const assignment = db.assignments.find((a) => a.id === assignmentId && a.type === "TEST");
  if (!assignment) return res.status(404).json({ error: "Тест не найден" });

  const user = db.users.find((u) => u.id === req.user.id);
  if (!user || user.group_id !== assignment.target_group_id) {
    return res.status(403).json({ error: "Тест не относится к вашей группе" });
  }

  const test = db.tests.find((t) => t.assignment_id === assignment.id);
  const questions = db.questions
    .filter((q) => q.test_id === test.id)
    .map((q) => ({ ...q, answers: db.answers.filter((a) => a.question_id === q.id).map((a) => ({ id: a.id, text: a.text })) }));

  return res.json({ assignment, questions });
});

app.post("/api/student/tests/:assignmentId/submit", auth, role("STUDENT"), (req, res) => {
  const assignmentId = Number(req.params.assignmentId);
  const assignment = db.assignments.find((a) => a.id === assignmentId && a.type === "TEST");
  if (!assignment) return res.status(404).json({ error: "Тест не найден" });

  const user = db.users.find((u) => u.id === req.user.id);
  if (!user || user.group_id !== assignment.target_group_id) {
    return res.status(403).json({ error: "Тест не относится к вашей группе" });
  }

  const answers = Array.isArray(req.body.answers) ? req.body.answers : null;
  if (!answers) return res.status(400).json({ error: "answers должен быть массивом" });

  const test = db.tests.find((t) => t.assignment_id === assignment.id);
  const questions = db.questions.filter((q) => q.test_id === test.id);

  const existing = db.submissions
    .filter((s) => s.student_id === req.user.id && s.assignment_id === assignment.id)
    .sort((a, b) => b.attempt_no - a.attempt_no)[0];
  const nextAttempt = existing ? existing.attempt_no + 1 : 1;

  const submission = insert("submissions", {
    student_id: req.user.id,
    assignment_id: assignment.id,
    file: null,
    score: 0,
    submitted_at: new Date().toISOString(),
    status: "SUBMITTED",
    attempt_no: nextAttempt,
  });

  let correctPoints = 0;

  for (const q of questions) {
    const allowedAnswerIds = db.answers
      .filter((a) => a.question_id === q.id)
      .map((a) => a.id);

    const selected = answers
      .filter((a) => Number(a.questionId) === q.id)
      .map((a) => Number(a.answerId))
      .filter((answerId) => allowedAnswerIds.includes(answerId));

    const correct = db.answers
      .filter((a) => a.question_id === q.id && a.is_correct === 1)
      .map((a) => a.id)
      .sort((a, b) => a - b);

    const selectedSorted = [...selected].sort((a, b) => a - b);
    const isCorrect = selectedSorted.length === correct.length && selectedSorted.every((v, i) => v === correct[i]);

    if (isCorrect) correctPoints += 1;

    for (const answerId of selected) {
      insert("test_answers", {
        submission_id: submission.id,
        question_id: q.id,
        answer_id: answerId,
      });
    }
  }

  submission.score = Math.min(
    assignment.max_score,
    Math.round((correctPoints / Math.max(questions.length, 1)) * assignment.max_score)
  );

  logAction(req.user.id, `Сдан тест #${assignment.id}, оценка ${submission.score}`);
  saveDb();

  return res.json({
    submissionId: submission.id,
    score: submission.score,
    correctPoints,
    totalQuestions: questions.length,
  });
});

app.post("/api/student/assignments/:assignmentId/upload", auth, role("STUDENT"), upload.single("file"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Файл обязателен" });

  const assignmentId = Number(req.params.assignmentId);
  const assignment = db.assignments.find((a) => a.id === assignmentId && a.type === "DOCUMENT");
  if (!assignment) return res.status(404).json({ error: "Задание не найдено" });

  const user = db.users.find((u) => u.id === req.user.id);
  if (!user || user.group_id !== assignment.target_group_id) {
    fs.unlinkSync(req.file.path);
    return res.status(403).json({ error: "Задание не относится к вашей группе" });
  }

  const allowed = [".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx"];
  const ext = path.extname(req.file.originalname).toLowerCase();
  if (!allowed.includes(ext)) {
    fs.unlinkSync(req.file.path);
    return res.status(400).json({ error: "Недопустимый формат файла" });
  }

  const existing = db.submissions
    .filter((s) => s.student_id === req.user.id && s.assignment_id === assignment.id)
    .sort((a, b) => b.attempt_no - a.attempt_no)[0];
  const nextAttempt = existing ? existing.attempt_no + 1 : 1;

  const submission = insert("submissions", {
    student_id: req.user.id,
    assignment_id: assignment.id,
    file: req.file.filename,
    score: null,
    submitted_at: new Date().toISOString(),
    status: "SUBMITTED",
    attempt_no: nextAttempt,
  });

  logAction(req.user.id, `Загружен файл по заданию #${assignment.id}`);
  saveDb();

  return res.status(201).json({ id: submission.id, file: submission.file });
});

app.get("/api/student/grades", auth, role("STUDENT"), (req, res) => {
  const rows = db.submissions
    .filter((s) => s.student_id === req.user.id)
    .sort((a, b) => new Date(b.submitted_at).getTime() - new Date(a.submitted_at).getTime())
    .map((s) => {
      const a = db.assignments.find((x) => x.id === s.assignment_id);
      const t = db.themes.find((x) => x.id === a.theme_id);
      const c = db.courses.find((x) => x.id === t.course_id);

      return {
        id: s.id,
        score: s.score,
        submitted_at: s.submitted_at,
        status: s.status,
        attempt_no: s.attempt_no,
        assignment_title: a.title,
        max_score: a.max_score,
        deadline: a.deadline,
        theme_title: t.title,
        course_title: c.title,
      };
    });

  return res.json(rows);
});

app.get("/api/admin/grades", auth, role("ADMIN"), (_, res) => {
  const rows = db.submissions
    .slice()
    .sort((a, b) => new Date(b.submitted_at).getTime() - new Date(a.submitted_at).getTime())
    .map((s) => {
      const u = db.users.find((x) => x.id === s.student_id);
      const a = db.assignments.find((x) => x.id === s.assignment_id);
      const g = db.groups.find((x) => x.id === (u ? u.group_id : null));

      return {
        id: s.id,
        score: s.score,
        submitted_at: s.submitted_at,
        status: s.status,
        file: s.file,
        student_name: u ? u.name : "",
        student_email: u ? u.email : "",
        assignment_title: a ? a.title : "",
        type: a ? a.type : "",
        max_score: a ? a.max_score : 100,
        group_name: g ? g.name : "",
      };
    });

  return res.json(rows);
});

app.patch("/api/admin/submissions/:id/score", auth, role("ADMIN"), (req, res) => {
  const row = db.submissions.find((s) => s.id === Number(req.params.id));
  if (!row) return res.status(404).json({ error: "Попытка сдачи не найдена" });

  const assignment = db.assignments.find((a) => a.id === row.assignment_id);
  const score = Number(req.body.score);
  if (Number.isNaN(score) || score < 0 || score > assignment.max_score) {
    return res.status(400).json({ error: `score должен быть 0..${assignment.max_score}` });
  }

  row.score = score;
  logAction(req.user.id, `Ручная корректировка оценки submission #${row.id}`);
  saveDb();
  return res.json({ ok: true });
});

app.post("/api/admin/submissions/:id/reopen", auth, role("ADMIN"), (req, res) => {
  const sub = db.submissions.find((s) => s.id === Number(req.params.id));
  if (!sub) return res.status(404).json({ error: "Попытка сдачи не найдена" });
  sub.status = "REOPENED";
  logAction(req.user.id, `Повторная попытка для submission #${sub.id}`);
  saveDb();
  return res.json({ ok: true });
});

app.get("/api/admin/dashboard", auth, role("ADMIN"), (_, res) => {
  const users = db.users.map(({ password_hash, ...safe }) => safe);

  const groupStats = db.groups.map((g) => {
    const students = db.users.filter((u) => u.role === "STUDENT" && u.group_id === g.id);
    const studentIds = students.map((s) => s.id);
    const scores = db.submissions.filter((s) => studentIds.includes(s.student_id) && typeof s.score === "number").map((s) => s.score);
    const avg_score = scores.length ? Math.round((scores.reduce((x, y) => x + y, 0) / scores.length) * 100) / 100 : null;

    return {
      id: g.id,
      name: g.name,
      students: students.length,
      avg_score,
    };
  });

  const completed = db.submissions.filter((s) => s.status === "SUBMITTED").length;
  const overdue = db.assignments.filter((a) => a.deadline && Date.now() > new Date(a.deadline).getTime()).length;

  return res.json({ users, groupStats, completed, overdue });
});

app.get("/api/admin/groups/:groupId/assignments", auth, role("ADMIN"), (req, res) => {
  const groupId = Number(req.params.groupId);
  const group = db.groups.find((g) => g.id === groupId);
  if (!group) return res.status(404).json({ error: "Группа не найдена" });

  const course = db.courses.find((c) => c.id === group.course_id);
  const themes = db.themes.filter((t) => t.course_id === group.course_id);

  const rows = themes.flatMap((theme) => {
    const assignments = db.assignments
      .filter((a) => a.theme_id === theme.id && a.target_group_id === groupId)
      .map((a) => {
        const category = db.categories.find((c) => c.id === a.category_id);
        return {
          id: a.id,
          title: a.title,
          type: a.type,
          theme_title: theme.title,
          category_name: category ? category.name : null,
          start_at: a.start_at,
          deadline: a.deadline,
          max_score: a.max_score,
        };
      });

    return assignments;
  });

  const studentsCount = db.users.filter((u) => u.role === "STUDENT" && u.group_id === groupId).length;

  return res.json({
    group: {
      id: group.id,
      name: group.name,
      course_id: group.course_id,
      course_title: course ? course.title : "",
      students_count: studentsCount,
    },
    assignments: rows,
  });
});

app.get("/api/admin/export/grades", auth, role("ADMIN"), (_, res) => {
  const header = ["student_name", "email", "assignment_title", "score", "submitted_at"];
  const rows = db.submissions
    .slice()
    .sort((a, b) => new Date(b.submitted_at).getTime() - new Date(a.submitted_at).getTime())
    .map((s) => {
      const user = db.users.find((u) => u.id === s.student_id);
      const assignment = db.assignments.find((a) => a.id === s.assignment_id);
      return [
        user ? user.name : "",
        user ? user.email : "",
        assignment ? assignment.title : "",
        s.score == null ? "" : s.score,
        s.submitted_at,
      ];
    });

  const csv = [header.join(",")]
    .concat(rows.map((r) => r.map(escapeCsvValue).join(",")))
    .join("\n");

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", "attachment; filename=grades.csv");
  return res.send(csv);
});

app.use((error, req, res, next) => {
  if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
    return res.status(400).json({ error: `Файл слишком большой. Макс: ${MAX_FILE_SIZE_MB}MB` });
  }

  if (error) {
    return res.status(500).json({ error: "Ошибка сервера", details: error.message });
  }

  return next();
});

app.get("*", (_, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

async function bootstrap() {
  ensureRuntimeDirs();
  await initStorage();
  seedData();

  app.listen(PORT, () => {
    console.log(`LMS server started on http://localhost:${PORT}`);
    console.log("Demo admin: admin@lms.local / admin123");
    console.log("Demo student: student@lms.local / student123");
  });
}

bootstrap().catch((error) => {
  console.error("Server startup failed.");
  console.error(error.message);
  process.exit(1);
});
