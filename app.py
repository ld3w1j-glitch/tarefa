import calendar
import json
import math
import mimetypes
import os
import re
import secrets
import shutil
import sqlite3
import uuid
from datetime import datetime
from functools import wraps
from pathlib import Path
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from flask import (
    Flask,
    abort,
    flash,
    g,
    jsonify,
    redirect,
    render_template,
    request,
    send_from_directory,
    session,
    url_for,
)
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import check_password_hash, generate_password_hash
from werkzeug.utils import secure_filename


BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = Path(os.environ.get("DATA_DIR", BASE_DIR / "data")).resolve()
DATABASE_PATH = Path(os.environ.get("DATABASE_PATH", DATA_DIR / "tarefas.db")).resolve()
UPLOAD_DIR = Path(os.environ.get("UPLOAD_DIR", DATA_DIR / "uploads")).resolve()

DATA_DIR.mkdir(parents=True, exist_ok=True)
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
DATABASE_PATH.parent.mkdir(parents=True, exist_ok=True)


def persistent_secret_key():
    configured = os.environ.get("SECRET_KEY", "").strip()
    if configured:
        return configured

    secret_file = DATA_DIR / ".flask_secret"
    if secret_file.exists():
        return secret_file.read_text(encoding="utf-8").strip()

    generated = secrets.token_hex(32)
    secret_file.write_text(generated, encoding="utf-8")
    return generated


app = Flask(__name__)
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)
app.config.update(
    SECRET_KEY=persistent_secret_key(),
    DATABASE_PATH=str(DATABASE_PATH),
    UPLOAD_DIR=str(UPLOAD_DIR),
    MAX_CONTENT_LENGTH=int(os.environ.get("MAX_UPLOAD_MB", "100")) * 1024 * 1024,
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.environ.get("COOKIE_SECURE", "0") == "1",
)

try:
    APP_TIMEZONE = ZoneInfo(os.environ.get("APP_TIMEZONE", "America/Sao_Paulo"))
except ZoneInfoNotFoundError:
    APP_TIMEZONE = ZoneInfo("UTC")


STATUS_LABELS = {
    "em_processo": "Em processo",
    "aguardando": "Aguardando",
    "realizada": "Realizada",
}

CATEGORY_LABELS = {
    "imagem": "Imagens",
    "texto": "Textos",
    "planilha": "Planilhas e Excel",
    "photoshop": "Photoshop",
    "illustrator": "Illustrator",
    "vetor": "Vetores",
    "documento": "Documentos",
    "apresentacao": "Apresentações",
    "video": "Vídeos",
    "audio": "Áudios",
    "compactado": "Compactados",
    "outro": "Outros",
}

CATEGORY_EXTENSIONS = {
    "imagem": {"png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "heic"},
    "texto": {"txt", "md", "rtf", "log", "json", "xml", "yaml", "yml"},
    "planilha": {"xls", "xlsx", "xlsm", "csv", "ods", "tsv"},
    "photoshop": {"psd", "psb"},
    "illustrator": {"ai", "ait"},
    "vetor": {"svg", "eps", "cdr", "dxf", "dwg"},
    "documento": {"pdf", "doc", "docx", "odt"},
    "apresentacao": {"ppt", "pptx", "odp"},
    "video": {"mp4", "mov", "avi", "mkv", "webm", "m4v"},
    "audio": {"mp3", "wav", "ogg", "m4a", "flac", "aac"},
    "compactado": {"zip", "rar", "7z", "tar", "gz", "bz2"},
}

PREVIEWABLE_IMAGE_EXTENSIONS = {"png", "jpg", "jpeg", "gif", "webp", "bmp"}
BOARD_COORD_LIMIT = 1_000_000


def now_local():
    return datetime.now(APP_TIMEZONE).replace(microsecond=0)


def to_db_datetime(value):
    return value.isoformat(timespec="seconds")


def month_deadline(created_at):
    last_day = calendar.monthrange(created_at.year, created_at.month)[1]
    return created_at.replace(day=last_day, hour=23, minute=59, second=59, microsecond=0)


def file_category(filename):
    extension = Path(filename).suffix.lower().lstrip(".")
    for category, extensions in CATEGORY_EXTENSIONS.items():
        if extension in extensions:
            return category, extension
    return "outro", extension or "sem extensão"


def format_bytes(size):
    value = float(size or 0)
    units = ["B", "KB", "MB", "GB"]
    for unit in units:
        if value < 1024 or unit == units[-1]:
            return f"{value:.0f} {unit}" if unit == "B" else f"{value:.1f} {unit}"
        value /= 1024


def get_db():
    if "db" not in g:
        g.db = sqlite3.connect(
            app.config["DATABASE_PATH"],
            detect_types=sqlite3.PARSE_DECLTYPES,
            timeout=15,
        )
        g.db.row_factory = sqlite3.Row
        g.db.execute("PRAGMA foreign_keys = ON")
        g.db.execute("PRAGMA journal_mode = WAL")
    return g.db


@app.teardown_appcontext
def close_db(_error=None):
    database = g.pop("db", None)
    if database is not None:
        database.close()


def init_db():
    database = get_db()
    database.executescript(
        """
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE COLLATE NOCASE,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('admin', 'member')),
            is_active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            requester_name TEXT NOT NULL,
            assignee_id INTEGER,
            created_by INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'em_processo'
                CHECK(status IN ('em_processo', 'aguardando', 'realizada')),
            created_at TEXT NOT NULL,
            due_at TEXT NOT NULL,
            completed_at TEXT,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (assignee_id) REFERENCES users(id) ON DELETE SET NULL,
            FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT
        );

        CREATE TABLE IF NOT EXISTS notes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            body TEXT NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
        );

        CREATE TABLE IF NOT EXISTS files (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id INTEGER NOT NULL,
            uploaded_by INTEGER NOT NULL,
            original_name TEXT NOT NULL,
            stored_name TEXT NOT NULL,
            extension TEXT NOT NULL,
            category TEXT NOT NULL,
            mime_type TEXT NOT NULL,
            size_bytes INTEGER NOT NULL DEFAULT 0,
            uploaded_at TEXT NOT NULL,
            FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
            FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE RESTRICT
        );

        CREATE TABLE IF NOT EXISTS board_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id INTEGER NOT NULL,
            item_type TEXT NOT NULL CHECK(item_type IN ('file', 'text')),
            file_id INTEGER,
            content TEXT NOT NULL DEFAULT '',
            color TEXT NOT NULL DEFAULT '#fff1a8',
            x REAL NOT NULL DEFAULT 120,
            y REAL NOT NULL DEFAULT 120,
            width REAL NOT NULL DEFAULT 240,
            height REAL NOT NULL DEFAULT 180,
            z_index INTEGER NOT NULL DEFAULT 1,
            rotation REAL NOT NULL DEFAULT 0,
            created_by INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
            FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE,
            FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT
        );

        CREATE TABLE IF NOT EXISTS board_strokes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id INTEGER NOT NULL,
            color TEXT NOT NULL,
            gradient_enabled INTEGER NOT NULL DEFAULT 0,
            end_color TEXT NOT NULL DEFAULT '#3b82f6',
            start_opacity REAL NOT NULL DEFAULT 1,
            end_opacity REAL NOT NULL DEFAULT 1,
            gradient_angle REAL NOT NULL DEFAULT 0,
            gradient_intensity REAL NOT NULL DEFAULT 1,
            width REAL NOT NULL,
            opacity REAL NOT NULL DEFAULT 1,
            points_json TEXT NOT NULL,
            created_by INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
            FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT
        );

        CREATE TABLE IF NOT EXISTS board_shapes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id INTEGER NOT NULL,
            shape_type TEXT NOT NULL CHECK(shape_type IN ('circle', 'square', 'arrow')),
            color TEXT NOT NULL,
            x1 REAL NOT NULL,
            y1 REAL NOT NULL,
            x2 REAL NOT NULL,
            y2 REAL NOT NULL,
            stroke_width REAL NOT NULL DEFAULT 4,
            created_by INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
            FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT
        );

        CREATE TABLE IF NOT EXISTS board_pen_texts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id INTEGER NOT NULL,
            content TEXT NOT NULL,
            color TEXT NOT NULL,
            x REAL NOT NULL,
            y REAL NOT NULL,
            font_size REAL NOT NULL DEFAULT 24,
            created_by INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
            FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT
        );

        CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
        CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee_id);
        CREATE INDEX IF NOT EXISTS idx_files_task ON files(task_id);
        CREATE INDEX IF NOT EXISTS idx_notes_task ON notes(task_id);
        CREATE INDEX IF NOT EXISTS idx_board_items_task ON board_items(task_id);
        CREATE INDEX IF NOT EXISTS idx_board_strokes_task ON board_strokes(task_id);
        CREATE INDEX IF NOT EXISTS idx_board_shapes_task ON board_shapes(task_id);
        CREATE INDEX IF NOT EXISTS idx_board_pen_texts_task ON board_pen_texts(task_id);
        """
    )
    database.commit()


with app.app_context():
    init_db()


@app.before_request
def load_user_and_check_csrf():
    if "csrf_token" not in session:
        session["csrf_token"] = secrets.token_urlsafe(32)

    user_id = session.get("user_id")
    g.user = None
    if user_id:
        g.user = get_db().execute(
            "SELECT * FROM users WHERE id = ? AND is_active = 1", (user_id,)
        ).fetchone()
        if g.user is None:
            session.clear()

    if request.method in {"POST", "PUT", "PATCH", "DELETE"}:
        sent_token = request.form.get("csrf_token") or request.headers.get("X-CSRF-Token")
        expected_token = session.get("csrf_token")
        if not expected_token or not sent_token or not secrets.compare_digest(sent_token, expected_token):
            abort(400, description="A sessão do formulário expirou. Atualize a página e tente novamente.")


@app.after_request
def add_security_headers(response):
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    return response


@app.context_processor
def inject_globals():
    return {
        "csrf_token": session.get("csrf_token", ""),
        "current_user": g.user,
        "status_labels": STATUS_LABELS,
        "category_labels": CATEGORY_LABELS,
    }


@app.template_filter("datetime_br")
def datetime_br(value):
    if not value:
        return "—"
    try:
        parsed = datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return value
    return parsed.strftime("%d/%m/%Y às %H:%M")


@app.template_filter("date_br")
def date_br(value):
    if not value:
        return "—"
    try:
        parsed = datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return value
    return parsed.strftime("%d/%m/%Y")


@app.template_filter("filesize")
def filesize_filter(value):
    return format_bytes(value)


def login_required(view):
    @wraps(view)
    def wrapped_view(**kwargs):
        if g.user is None:
            return redirect(url_for("login", next=request.path))
        return view(**kwargs)

    return wrapped_view


def admin_required(view):
    @wraps(view)
    @login_required
    def wrapped_view(**kwargs):
        if g.user["role"] != "admin":
            abort(403)
        return view(**kwargs)

    return wrapped_view


def task_or_404(task_id):
    task = get_db().execute(
        """
        SELECT t.*, assignee.name AS assignee_name, assignee.email AS assignee_email,
               creator.name AS creator_name
        FROM tasks t
        LEFT JOIN users assignee ON assignee.id = t.assignee_id
        JOIN users creator ON creator.id = t.created_by
        WHERE t.id = ?
        """,
        (task_id,),
    ).fetchone()
    if task is None:
        abort(404)
    return task


def valid_internal_redirect(target):
    if not target:
        return False
    parsed = urlsplit(target)
    return not parsed.scheme and not parsed.netloc and target.startswith("/")


@app.route("/health")
def health():
    try:
        get_db().execute("SELECT 1").fetchone()
        return jsonify(status="ok")
    except sqlite3.Error:
        return jsonify(status="error"), 503


@app.route("/")
def index():
    if g.user:
        return redirect(url_for("dashboard"))
    user_count = get_db().execute("SELECT COUNT(*) FROM users").fetchone()[0]
    return redirect(url_for("setup" if user_count == 0 else "login"))


@app.route("/setup", methods=["GET", "POST"])
def setup():
    database = get_db()
    if database.execute("SELECT COUNT(*) FROM users").fetchone()[0] > 0:
        return redirect(url_for("login"))

    if request.method == "POST":
        name = request.form.get("name", "").strip()
        email = request.form.get("email", "").strip().lower()
        password = request.form.get("password", "")
        confirmation = request.form.get("password_confirmation", "")

        if len(name) < 2:
            flash("Informe seu nome.", "error")
        elif "@" not in email:
            flash("Informe um e-mail válido.", "error")
        elif len(password) < 8:
            flash("A senha precisa ter pelo menos 8 caracteres.", "error")
        elif password != confirmation:
            flash("As senhas não coincidem.", "error")
        else:
            cursor = database.execute(
                """
                INSERT INTO users (name, email, password_hash, role, created_at)
                VALUES (?, ?, ?, 'admin', ?)
                """,
                (name, email, generate_password_hash(password), to_db_datetime(now_local())),
            )
            database.commit()
            session.clear()
            session["user_id"] = cursor.lastrowid
            session["csrf_token"] = secrets.token_urlsafe(32)
            flash("Conta administradora criada com sucesso.", "success")
            return redirect(url_for("dashboard"))

    return render_template("setup.html")


@app.route("/login", methods=["GET", "POST"])
def login():
    if g.user:
        return redirect(url_for("dashboard"))

    if get_db().execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0:
        return redirect(url_for("setup"))

    if request.method == "POST":
        email = request.form.get("email", "").strip().lower()
        password = request.form.get("password", "")
        user = get_db().execute(
            "SELECT * FROM users WHERE email = ? AND is_active = 1", (email,)
        ).fetchone()

        if user is None or not check_password_hash(user["password_hash"], password):
            flash("E-mail ou senha incorretos.", "error")
        else:
            session.clear()
            session["user_id"] = user["id"]
            session["csrf_token"] = secrets.token_urlsafe(32)
            destination = request.args.get("next")
            return redirect(destination if valid_internal_redirect(destination) else url_for("dashboard"))

    return render_template("login.html")


@app.post("/logout")
@login_required
def logout():
    session.clear()
    return redirect(url_for("login"))


@app.route("/dashboard")
@login_required
def dashboard():
    database = get_db()
    query = request.args.get("q", "").strip()
    status = request.args.get("status", "").strip()
    assignee = request.args.get("assignee", "").strip()

    clauses = ["1 = 1"]
    params = []
    if query:
        clauses.append("(t.title LIKE ? OR t.description LIKE ? OR t.requester_name LIKE ?)")
        term = f"%{query}%"
        params.extend([term, term, term])
    if status in STATUS_LABELS:
        clauses.append("t.status = ?")
        params.append(status)
    if assignee.isdigit():
        clauses.append("t.assignee_id = ?")
        params.append(int(assignee))

    tasks = database.execute(
        f"""
        SELECT t.*, assignee.name AS assignee_name, creator.name AS creator_name,
               (SELECT COUNT(*) FROM files f WHERE f.task_id = t.id) AS file_count,
               (SELECT COUNT(*) FROM notes n WHERE n.task_id = t.id) AS note_count
        FROM tasks t
        LEFT JOIN users assignee ON assignee.id = t.assignee_id
        JOIN users creator ON creator.id = t.created_by
        WHERE {' AND '.join(clauses)}
        ORDER BY CASE t.status WHEN 'aguardando' THEN 0 WHEN 'em_processo' THEN 1 ELSE 2 END,
                 t.due_at ASC, t.created_at DESC
        """,
        params,
    ).fetchall()

    counts = {row["status"]: row["total"] for row in database.execute(
        "SELECT status, COUNT(*) AS total FROM tasks GROUP BY status"
    ).fetchall()}
    counts["total"] = sum(counts.values())

    users = database.execute(
        "SELECT id, name FROM users WHERE is_active = 1 ORDER BY name"
    ).fetchall()
    current_iso = to_db_datetime(now_local())
    return render_template(
        "dashboard.html",
        tasks=tasks,
        counts=counts,
        users=users,
        current_iso=current_iso,
        filters={"q": query, "status": status, "assignee": assignee},
    )


def save_uploaded_files(uploaded_files, task_id, user_id):
    database = get_db()
    task_folder = Path(app.config["UPLOAD_DIR"]) / f"task_{task_id}"
    task_folder.mkdir(parents=True, exist_ok=True)
    current_count = database.execute(
        "SELECT COUNT(*) FROM board_items WHERE task_id = ?", (task_id,)
    ).fetchone()[0]
    saved = 0

    for incoming in uploaded_files:
        if incoming is None or not incoming.filename:
            continue

        original_name = Path(incoming.filename).name.strip()
        safe_name = secure_filename(original_name)
        if not safe_name:
            safe_name = "arquivo"
        category, extension = file_category(original_name)
        suffix = f".{extension}" if extension and extension != "sem extensão" else ""
        stored_name = f"{uuid.uuid4().hex}{suffix.lower()}"
        destination = task_folder / stored_name
        incoming.save(destination)

        mime_type = incoming.mimetype or mimetypes.guess_type(original_name)[0] or "application/octet-stream"
        uploaded_at = to_db_datetime(now_local())
        cursor = database.execute(
            """
            INSERT INTO files
                (task_id, uploaded_by, original_name, stored_name, extension, category,
                 mime_type, size_bytes, uploaded_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                task_id,
                user_id,
                original_name,
                stored_name,
                extension,
                category,
                mime_type,
                destination.stat().st_size,
                uploaded_at,
            ),
        )

        board_index = current_count + saved
        x = 120 + (board_index % 4) * 290
        y = 120 + (board_index // 4) * 230
        width, height = (260, 190) if category == "imagem" else (230, 145)
        database.execute(
            """
            INSERT INTO board_items
                (task_id, item_type, file_id, x, y, width, height, z_index,
                 created_by, created_at, updated_at)
            VALUES (?, 'file', ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                task_id,
                cursor.lastrowid,
                x,
                y,
                width,
                height,
                board_index + 1,
                user_id,
                uploaded_at,
                uploaded_at,
            ),
        )
        saved += 1

    database.commit()
    return saved


@app.route("/tasks/new", methods=["GET", "POST"])
@login_required
def new_task():
    database = get_db()
    users = database.execute(
        "SELECT id, name FROM users WHERE is_active = 1 ORDER BY name"
    ).fetchall()

    if request.method == "POST":
        title = request.form.get("title", "").strip()
        description = request.form.get("description", "").strip()
        requester_name = request.form.get("requester_name", "").strip()
        assignee_raw = request.form.get("assignee_id", "").strip()
        status = request.form.get("status", "em_processo")
        assignee_id = int(assignee_raw) if assignee_raw.isdigit() else None

        if len(title) < 3:
            flash("Informe um título com pelo menos 3 caracteres.", "error")
        elif not requester_name:
            flash("Informe quem passou a tarefa.", "error")
        elif status not in STATUS_LABELS:
            flash("Selecione um status válido.", "error")
        elif assignee_id and not database.execute(
            "SELECT 1 FROM users WHERE id = ? AND is_active = 1", (assignee_id,)
        ).fetchone():
            flash("O responsável selecionado não existe.", "error")
        else:
            created_at = now_local()
            completed_at = to_db_datetime(created_at) if status == "realizada" else None
            cursor = database.execute(
                """
                INSERT INTO tasks
                    (title, description, requester_name, assignee_id, created_by, status,
                     created_at, due_at, completed_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    title,
                    description,
                    requester_name,
                    assignee_id,
                    g.user["id"],
                    status,
                    to_db_datetime(created_at),
                    to_db_datetime(month_deadline(created_at)),
                    completed_at,
                    to_db_datetime(created_at),
                ),
            )
            database.commit()
            task_id = cursor.lastrowid
            saved = save_uploaded_files(request.files.getlist("files"), task_id, g.user["id"])
            flash(
                f"Tarefa criada com sucesso{f' com {saved} arquivo(s)' if saved else ''}.",
                "success",
            )
            return redirect(url_for("task_detail", task_id=task_id))

    return render_template("task_form.html", users=users, task=None)


@app.route("/tasks/<int:task_id>/edit", methods=["GET", "POST"])
@login_required
def edit_task(task_id):
    database = get_db()
    task = task_or_404(task_id)
    users = database.execute(
        "SELECT id, name FROM users WHERE is_active = 1 ORDER BY name"
    ).fetchall()

    if request.method == "POST":
        title = request.form.get("title", "").strip()
        description = request.form.get("description", "").strip()
        requester_name = request.form.get("requester_name", "").strip()
        assignee_raw = request.form.get("assignee_id", "").strip()
        assignee_id = int(assignee_raw) if assignee_raw.isdigit() else None
        status = request.form.get("status", "")

        if len(title) < 3 or not requester_name or status not in STATUS_LABELS:
            flash("Revise os dados obrigatórios da tarefa.", "error")
        else:
            completed_at = task["completed_at"]
            if status == "realizada" and task["status"] != "realizada":
                completed_at = to_db_datetime(now_local())
            elif status != "realizada":
                completed_at = None
            database.execute(
                """
                UPDATE tasks
                SET title = ?, description = ?, requester_name = ?, assignee_id = ?,
                    status = ?, completed_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    title,
                    description,
                    requester_name,
                    assignee_id,
                    status,
                    completed_at,
                    to_db_datetime(now_local()),
                    task_id,
                ),
            )
            database.commit()
            flash("Tarefa atualizada.", "success")
            return redirect(url_for("task_detail", task_id=task_id))

    return render_template("task_form.html", users=users, task=task)


@app.route("/tasks/<int:task_id>")
@login_required
def task_detail(task_id):
    database = get_db()
    task = task_or_404(task_id)
    files = database.execute(
        """
        SELECT f.*, u.name AS uploader_name
        FROM files f JOIN users u ON u.id = f.uploaded_by
        WHERE f.task_id = ?
        ORDER BY f.category, f.uploaded_at DESC
        """,
        (task_id,),
    ).fetchall()
    notes = database.execute(
        """
        SELECT n.*, u.name AS author_name
        FROM notes n JOIN users u ON u.id = n.user_id
        WHERE n.task_id = ? ORDER BY n.created_at DESC
        """,
        (task_id,),
    ).fetchall()
    grouped_files = {category: [] for category in CATEGORY_LABELS}
    for item in files:
        grouped_files.setdefault(item["category"], []).append(item)
    return render_template(
        "task_detail.html",
        task=task,
        files=files,
        notes=notes,
        grouped_files=grouped_files,
        current_iso=to_db_datetime(now_local()),
    )


@app.post("/tasks/<int:task_id>/status")
@login_required
def update_task_status(task_id):
    task = task_or_404(task_id)
    status = request.form.get("status", "")
    if status not in STATUS_LABELS:
        abort(400, description="Status inválido.")
    completed_at = task["completed_at"]
    if status == "realizada" and task["status"] != "realizada":
        completed_at = to_db_datetime(now_local())
    elif status != "realizada":
        completed_at = None
    get_db().execute(
        "UPDATE tasks SET status = ?, completed_at = ?, updated_at = ? WHERE id = ?",
        (status, completed_at, to_db_datetime(now_local()), task_id),
    )
    get_db().commit()
    flash("Status atualizado.", "success")
    return redirect(request.referrer or url_for("task_detail", task_id=task_id))


@app.post("/tasks/<int:task_id>/delete")
@admin_required
def delete_task(task_id):
    task_or_404(task_id)
    database = get_db()
    database.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
    database.commit()

    task_folder = Path(app.config["UPLOAD_DIR"]) / f"task_{task_id}"
    if task_folder.exists():
        shutil.rmtree(task_folder, ignore_errors=True)

    flash("Tarefa removida com todos os arquivos, anotações e itens do storyboard.", "success")
    return redirect(url_for("dashboard"))


@app.post("/tasks/<int:task_id>/notes")
@login_required
def add_note(task_id):
    task_or_404(task_id)
    body = request.form.get("body", "").strip()
    if not body:
        flash("Escreva a anotação antes de salvar.", "error")
    elif len(body) > 5000:
        flash("A anotação deve ter no máximo 5.000 caracteres.", "error")
    else:
        get_db().execute(
            "INSERT INTO notes (task_id, user_id, body, created_at) VALUES (?, ?, ?, ?)",
            (task_id, g.user["id"], body, to_db_datetime(now_local())),
        )
        get_db().commit()
        flash("Anotação adicionada.", "success")
    return redirect(url_for("task_detail", task_id=task_id, tab="notes"))


@app.post("/tasks/<int:task_id>/files")
@login_required
def upload_files(task_id):
    task_or_404(task_id)
    saved = save_uploaded_files(request.files.getlist("files"), task_id, g.user["id"])
    if saved:
        flash(f"{saved} arquivo(s) enviado(s) e adicionado(s) ao storyboard.", "success")
    else:
        flash("Selecione pelo menos um arquivo.", "error")
    return redirect(url_for("task_detail", task_id=task_id))


@app.route("/files/<int:file_id>/download")
@login_required
def download_file(file_id):
    item = get_db().execute("SELECT * FROM files WHERE id = ?", (file_id,)).fetchone()
    if item is None:
        abort(404)
    task_folder = Path(app.config["UPLOAD_DIR"]) / f"task_{item['task_id']}"
    return send_from_directory(
        task_folder,
        item["stored_name"],
        as_attachment=True,
        download_name=item["original_name"],
        mimetype=item["mime_type"],
    )


@app.route("/files/<int:file_id>/preview")
@login_required
def preview_file(file_id):
    item = get_db().execute("SELECT * FROM files WHERE id = ?", (file_id,)).fetchone()
    if item is None or item["extension"].lower() not in PREVIEWABLE_IMAGE_EXTENSIONS:
        abort(404)
    task_folder = Path(app.config["UPLOAD_DIR"]) / f"task_{item['task_id']}"
    response = send_from_directory(
        task_folder,
        item["stored_name"],
        as_attachment=False,
        mimetype=item["mime_type"],
        max_age=3600,
    )
    response.headers["Cache-Control"] = "private, max-age=3600"
    return response


@app.post("/files/<int:file_id>/delete")
@login_required
def delete_file(file_id):
    database = get_db()
    item = database.execute("SELECT * FROM files WHERE id = ?", (file_id,)).fetchone()
    if item is None:
        abort(404)
    if g.user["role"] != "admin" and item["uploaded_by"] != g.user["id"]:
        abort(403)
    task_id = item["task_id"]
    stored_path = Path(app.config["UPLOAD_DIR"]) / f"task_{task_id}" / item["stored_name"]
    database.execute("DELETE FROM files WHERE id = ?", (file_id,))
    database.commit()
    stored_path.unlink(missing_ok=True)
    flash("Arquivo removido.", "success")
    return redirect(url_for("task_detail", task_id=task_id))


@app.route("/tasks/<int:task_id>/board")
@login_required
def task_board(task_id):
    database = get_db()
    task = task_or_404(task_id)
    rows = database.execute(
        """
        SELECT bi.*, f.original_name, f.extension, f.category, f.size_bytes
        FROM board_items bi
        LEFT JOIN files f ON f.id = bi.file_id
        WHERE bi.task_id = ?
        ORDER BY bi.z_index, bi.id
        """,
        (task_id,),
    ).fetchall()
    strokes = database.execute(
        "SELECT * FROM board_strokes WHERE task_id = ? ORDER BY id",
        (task_id,),
    ).fetchall()
    shapes = database.execute(
        "SELECT * FROM board_shapes WHERE task_id = ? ORDER BY id",
        (task_id,),
    ).fetchall()
    pen_texts = database.execute(
        "SELECT * FROM board_pen_texts WHERE task_id = ? ORDER BY id",
        (task_id,),
    ).fetchall()

    board_items = []
    for row in rows:
        item = dict(row)
        item["preview_url"] = None
        item["download_url"] = None
        if item["file_id"]:
            item["download_url"] = url_for("download_file", file_id=item["file_id"])
            if (item["extension"] or "").lower() in PREVIEWABLE_IMAGE_EXTENSIONS:
                item["preview_url"] = url_for("preview_file", file_id=item["file_id"])
        board_items.append(item)

    board_strokes = []
    for row in strokes:
        stroke = dict(row)
        try:
            stroke["points"] = json.loads(stroke.pop("points_json"))
        except (ValueError, TypeError):
            stroke["points"] = []
        board_strokes.append(stroke)

    return render_template(
        "board.html",
        task=task,
        board_items=board_items,
        board_strokes=board_strokes,
        board_shapes=[dict(row) for row in shapes],
        board_pen_texts=[dict(row) for row in pen_texts],
    )


@app.post("/tasks/<int:task_id>/board/items/text")
@login_required
def add_board_text(task_id):
    task_or_404(task_id)
    payload = request.get_json(silent=True) or {}
    content = str(payload.get("content", "")).strip()
    color = str(payload.get("color", "#fff1a8"))
    if not content or len(content) > 2000:
        return jsonify(error="Escreva uma nota de até 2.000 caracteres."), 400
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
        color = "#fff1a8"
    try:
        position_x = max(-BOARD_COORD_LIMIT, min(BOARD_COORD_LIMIT, float(payload.get("x", 160))))
        position_y = max(-BOARD_COORD_LIMIT, min(BOARD_COORD_LIMIT, float(payload.get("y", 160))))
    except (TypeError, ValueError):
        return jsonify(error="Posição da nota inválida."), 400
    database = get_db()
    top = database.execute(
        "SELECT COALESCE(MAX(z_index), 0) FROM board_items WHERE task_id = ?", (task_id,)
    ).fetchone()[0]
    created_at = to_db_datetime(now_local())
    cursor = database.execute(
        """
        INSERT INTO board_items
            (task_id, item_type, content, color, x, y, width, height, z_index,
             created_by, created_at, updated_at)
        VALUES (?, 'text', ?, ?, ?, ?, 240, 180, ?, ?, ?, ?)
        """,
        (
            task_id,
            content,
            color,
            position_x,
            position_y,
            top + 1,
            g.user["id"],
            created_at,
            created_at,
        ),
    )
    database.commit()
    return jsonify(
        id=cursor.lastrowid,
        item_type="text",
        content=content,
        color=color,
        x=position_x,
        y=position_y,
        width=240,
        height=180,
        z_index=top + 1,
        rotation=0,
    )


@app.post("/tasks/<int:task_id>/board/layout")
@login_required
def save_board_layout(task_id):
    task_or_404(task_id)
    payload = request.get_json(silent=True) or {}
    items = payload.get("items", [])
    if not isinstance(items, list) or len(items) > 1000:
        return jsonify(error="Layout inválido."), 400

    database = get_db()
    updated_at = to_db_datetime(now_local())
    statements = []
    for raw in items:
        try:
            item_id = int(raw["id"])
            values = [
                float(raw.get("x", 0)),
                float(raw.get("y", 0)),
                float(raw.get("width", 240)),
                float(raw.get("height", 180)),
                int(raw.get("z_index", 1)),
                float(raw.get("rotation", 0)),
            ]
        except (KeyError, TypeError, ValueError):
            continue
        if not all(math.isfinite(value) for value in values):
            continue
        x = max(-BOARD_COORD_LIMIT, min(BOARD_COORD_LIMIT, values[0]))
        y = max(-BOARD_COORD_LIMIT, min(BOARD_COORD_LIMIT, values[1]))
        width = max(90, min(2400, values[2]))
        height = max(70, min(2400, values[3]))
        z_index = max(1, min(100000, int(values[4])))
        rotation = max(-180, min(180, values[5]))
        statements.append((x, y, width, height, z_index, rotation, updated_at, item_id, task_id))

    database.executemany(
        """
        UPDATE board_items
        SET x = ?, y = ?, width = ?, height = ?, z_index = ?, rotation = ?, updated_at = ?
        WHERE id = ? AND task_id = ?
        """,
        statements,
    )
    database.commit()
    return jsonify(ok=True, saved=len(statements))


@app.post("/tasks/<int:task_id>/board/items/<int:item_id>/delete")
@login_required
def delete_board_item(task_id, item_id):
    task_or_404(task_id)
    item = get_db().execute(
        "SELECT * FROM board_items WHERE id = ? AND task_id = ?", (item_id, task_id)
    ).fetchone()
    if item is None:
        abort(404)
    if item["item_type"] == "file":
        return jsonify(error="Remova o arquivo na tela da tarefa."), 400
    get_db().execute("DELETE FROM board_items WHERE id = ?", (item_id,))
    get_db().commit()
    return jsonify(ok=True)


def clean_stroke_points(raw_points):
    if not isinstance(raw_points, list) or len(raw_points) < 2 or len(raw_points) > 12000:
        return None
    clean = []
    for point in raw_points:
        if not isinstance(point, (list, tuple)) or len(point) != 2:
            return None
        try:
            x, y = float(point[0]), float(point[1])
        except (TypeError, ValueError):
            return None
        if not math.isfinite(x) or not math.isfinite(y):
            return None
        clean.append([
            round(max(-BOARD_COORD_LIMIT, min(BOARD_COORD_LIMIT, x)), 2),
            round(max(-BOARD_COORD_LIMIT, min(BOARD_COORD_LIMIT, y)), 2),
        ])
    return clean


@app.post("/tasks/<int:task_id>/board/strokes")
@login_required
def add_board_stroke(task_id):
    task_or_404(task_id)
    payload = request.get_json(silent=True) or {}
    points = clean_stroke_points(payload.get("points"))
    color = str(payload.get("color", "#e4493f"))
    end_color = str(payload.get("end_color", "#3b82f6"))
    gradient_enabled = 1 if payload.get("gradient_enabled") else 0
    try:
        width = max(1, min(80, float(payload.get("width", 6))))
        opacity = max(0.05, min(1, float(payload.get("opacity", 1))))
        start_opacity = max(0, min(1, float(payload.get("start_opacity", 1))))
        end_opacity = max(0, min(1, float(payload.get("end_opacity", 1))))
        gradient_angle = float(payload.get("gradient_angle", 0)) % 360
        gradient_intensity = max(0, min(1, float(payload.get("gradient_intensity", 1))))
    except (TypeError, ValueError):
        return jsonify(error="Configuração do pincel inválida."), 400
    if (
        points is None
        or not re.fullmatch(r"#[0-9a-fA-F]{6}", color)
        or not re.fullmatch(r"#[0-9a-fA-F]{6}", end_color)
    ):
        return jsonify(error="Traço inválido."), 400

    cursor = get_db().execute(
        """
        INSERT INTO board_strokes
            (task_id, color, gradient_enabled, end_color, start_opacity, end_opacity, gradient_angle,
             gradient_intensity, width, opacity, points_json, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            task_id,
            color,
            gradient_enabled,
            end_color,
            start_opacity,
            end_opacity,
            gradient_angle,
            gradient_intensity,
            width,
            opacity,
            json.dumps(points, separators=(",", ":")),
            g.user["id"],
            to_db_datetime(now_local()),
        ),
    )
    get_db().commit()
    return jsonify(id=cursor.lastrowid)


@app.post("/tasks/<int:task_id>/board/strokes/<int:stroke_id>/delete")
@login_required
def delete_board_stroke(task_id, stroke_id):
    task_or_404(task_id)
    cursor = get_db().execute(
        "DELETE FROM board_strokes WHERE id = ? AND task_id = ?", (stroke_id, task_id)
    )
    get_db().commit()
    if cursor.rowcount == 0:
        abort(404)
    return jsonify(ok=True)


@app.post("/tasks/<int:task_id>/board/shapes")
@login_required
def add_board_shape(task_id):
    task_or_404(task_id)
    payload = request.get_json(silent=True) or {}
    shape_type = str(payload.get("shape_type", ""))
    color = str(payload.get("color", "#e4493f"))
    if shape_type not in {"circle", "square", "arrow"}:
        return jsonify(error="Selecione uma forma válida."), 400
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
        return jsonify(error="Cor da forma inválida."), 400

    try:
        coordinates = [float(payload[key]) for key in ("x1", "y1", "x2", "y2")]
        stroke_width = max(1, min(16, float(payload.get("stroke_width", 4))))
    except (KeyError, TypeError, ValueError):
        return jsonify(error="Posição da forma inválida."), 400
    if not all(math.isfinite(value) for value in [*coordinates, stroke_width]):
        return jsonify(error="Posição da forma inválida."), 400
    x1, y1, x2, y2 = [
        round(max(-BOARD_COORD_LIMIT, min(BOARD_COORD_LIMIT, value)), 2)
        for value in coordinates
    ]
    if math.hypot(x2 - x1, y2 - y1) < 1:
        return jsonify(error="Arraste para definir o tamanho da forma."), 400

    cursor = get_db().execute(
        """
        INSERT INTO board_shapes
            (task_id, shape_type, color, x1, y1, x2, y2, stroke_width, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            task_id,
            shape_type,
            color,
            x1,
            y1,
            x2,
            y2,
            stroke_width,
            g.user["id"],
            to_db_datetime(now_local()),
        ),
    )
    get_db().commit()
    return jsonify(
        id=cursor.lastrowid,
        shape_type=shape_type,
        color=color,
        x1=x1,
        y1=y1,
        x2=x2,
        y2=y2,
        stroke_width=stroke_width,
    )


@app.post("/tasks/<int:task_id>/board/shapes/<int:shape_id>/delete")
@login_required
def delete_board_shape(task_id, shape_id):
    task_or_404(task_id)
    cursor = get_db().execute(
        "DELETE FROM board_shapes WHERE id = ? AND task_id = ?", (shape_id, task_id)
    )
    get_db().commit()
    if cursor.rowcount == 0:
        abort(404)
    return jsonify(ok=True)


@app.post("/tasks/<int:task_id>/board/pen-texts")
@login_required
def add_board_pen_text(task_id):
    task_or_404(task_id)
    payload = request.get_json(silent=True) or {}
    content = str(payload.get("content", "")).strip()
    color = str(payload.get("color", "#e4493f"))
    if not content or len(content) > 500:
        return jsonify(error="Digite um texto de até 500 caracteres."), 400
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
        return jsonify(error="Cor do texto inválida."), 400
    try:
        x = float(payload.get("x", 0))
        y = float(payload.get("y", 0))
        font_size = max(4, min(400, float(payload.get("font_size", 24))))
    except (TypeError, ValueError):
        return jsonify(error="Posição do texto inválida."), 400
    if not all(math.isfinite(value) for value in (x, y, font_size)):
        return jsonify(error="Posição do texto inválida."), 400
    x = round(max(-BOARD_COORD_LIMIT, min(BOARD_COORD_LIMIT, x)), 2)
    y = round(max(-BOARD_COORD_LIMIT, min(BOARD_COORD_LIMIT, y)), 2)

    cursor = get_db().execute(
        """
        INSERT INTO board_pen_texts
            (task_id, content, color, x, y, font_size, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            task_id,
            content,
            color,
            x,
            y,
            font_size,
            g.user["id"],
            to_db_datetime(now_local()),
        ),
    )
    get_db().commit()
    return jsonify(
        id=cursor.lastrowid,
        content=content,
        color=color,
        x=x,
        y=y,
        font_size=font_size,
    )


@app.post("/tasks/<int:task_id>/board/pen-texts/<int:text_id>/delete")
@login_required
def delete_board_pen_text(task_id, text_id):
    task_or_404(task_id)
    cursor = get_db().execute(
        "DELETE FROM board_pen_texts WHERE id = ? AND task_id = ?", (text_id, task_id)
    )
    get_db().commit()
    if cursor.rowcount == 0:
        abort(404)
    return jsonify(ok=True)


@app.route("/users", methods=["GET", "POST"])
@admin_required
def users():
    database = get_db()
    if request.method == "POST":
        name = request.form.get("name", "").strip()
        email = request.form.get("email", "").strip().lower()
        password = request.form.get("password", "")
        role = request.form.get("role", "member")
        if len(name) < 2 or "@" not in email or len(password) < 8 or role not in {"admin", "member"}:
            flash("Revise os dados. A senha precisa ter pelo menos 8 caracteres.", "error")
        else:
            try:
                database.execute(
                    """
                    INSERT INTO users (name, email, password_hash, role, created_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (name, email, generate_password_hash(password), role, to_db_datetime(now_local())),
                )
                database.commit()
                flash("Usuário criado.", "success")
                return redirect(url_for("users"))
            except sqlite3.IntegrityError:
                flash("Esse e-mail já está cadastrado.", "error")

    team = database.execute(
        "SELECT id, name, email, role, is_active, created_at FROM users ORDER BY name"
    ).fetchall()
    return render_template("users.html", users=team)


@app.errorhandler(400)
@app.errorhandler(403)
@app.errorhandler(404)
@app.errorhandler(413)
def handle_error(error):
    messages = {
        400: "Não foi possível processar esta solicitação.",
        403: "Você não tem permissão para fazer isso.",
        404: "A página ou o arquivo solicitado não foi encontrado.",
        413: f"O envio ultrapassou o limite de {os.environ.get('MAX_UPLOAD_MB', '100')} MB.",
    }
    description = getattr(error, "description", None)
    return render_template(
        "error.html",
        code=error.code,
        message=description if description and description != error.name else messages[error.code],
    ), error.code


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", "5000")), debug=os.environ.get("FLASK_DEBUG") == "1")
