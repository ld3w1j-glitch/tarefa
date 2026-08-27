import calendar
import io
import os
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path


TEST_ROOT = tempfile.TemporaryDirectory()
PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))
os.environ["DATA_DIR"] = TEST_ROOT.name
os.environ["DATABASE_PATH"] = str(Path(TEST_ROOT.name) / "test.db")
os.environ["UPLOAD_DIR"] = str(Path(TEST_ROOT.name) / "uploads")
os.environ["SECRET_KEY"] = "test-secret-key"
os.environ["COOKIE_SECURE"] = "0"

from app import app, clean_stroke_points, get_db  # noqa: E402


class ApplicationFlowTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app.config.update(TESTING=True)
        cls.client = app.test_client()

    def csrf(self):
        with self.client.session_transaction() as session:
            return session["csrf_token"]

    def test_complete_team_task_and_storyboard_flow(self):
        self.assertEqual(
            clean_stroke_points([[15000, 9000], [18000, 12000]]),
            [[15000.0, 9000.0], [18000.0, 12000.0]],
        )
        response = self.client.get("/setup")
        self.assertEqual(response.status_code, 200)

        response = self.client.post(
            "/setup",
            data={
                "csrf_token": self.csrf(),
                "name": "Administrador",
                "email": "admin@example.com",
                "password": "senha-segura",
                "password_confirmation": "senha-segura",
            },
            follow_redirects=True,
        )
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"Tarefas", response.data)

        response = self.client.post(
            "/users",
            data={
                "csrf_token": self.csrf(),
                "name": "Ana Designer",
                "email": "ana@example.com",
                "password": "outra-senha",
                "role": "member",
            },
            follow_redirects=True,
        )
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"Ana Designer", response.data)

        with app.app_context():
            assignee_id = get_db().execute(
                "SELECT id FROM users WHERE email = 'ana@example.com'"
            ).fetchone()[0]

        response = self.client.post(
            "/tasks/new",
            data={
                "csrf_token": self.csrf(),
                "title": "Storyboard da campanha",
                "description": "Reunir as referencias visuais.",
                "requester_name": "Ronaldo",
                "assignee_id": str(assignee_id),
                "status": "em_processo",
                "files": [
                    (io.BytesIO(b"fake-png-content"), "referencia.png"),
                    (io.BytesIO(b"fake-xlsx-content"), "custos.xlsx"),
                ],
            },
            content_type="multipart/form-data",
            follow_redirects=True,
        )
        self.assertEqual(response.status_code, 200)
        self.assertIn("Storyboard da campanha".encode(), response.data)
        self.assertIn("Planilhas e Excel".encode(), response.data)
        self.assertIn("Excluir tarefa".encode(), response.data)

        with app.app_context():
            database = get_db()
            task = database.execute("SELECT * FROM tasks").fetchone()
            task_id = task["id"]
            due = datetime.fromisoformat(task["due_at"])
            self.assertEqual(due.day, calendar.monthrange(due.year, due.month)[1])
            self.assertEqual((due.hour, due.minute, due.second), (23, 59, 59))
            self.assertEqual(database.execute("SELECT COUNT(*) FROM files").fetchone()[0], 2)
            self.assertEqual(database.execute("SELECT COUNT(*) FROM board_items WHERE item_type='file'").fetchone()[0], 2)
            image_board_id = database.execute(
                """
                SELECT bi.id FROM board_items bi
                JOIN files f ON f.id = bi.file_id
                WHERE f.extension = 'png'
                """
            ).fetchone()[0]

        response = self.client.post(
            f"/tasks/{task_id}/notes",
            data={"csrf_token": self.csrf(), "body": "Usar a segunda referencia como base."},
            follow_redirects=True,
        )
        self.assertEqual(response.status_code, 200)
        self.assertIn("Usar a segunda referencia".encode(), response.data)

        response = self.client.post(
            f"/tasks/{task_id}/board/items/text",
            json={"content": "Ideia principal", "color": "#fff1a8", "x": 400, "y": 300},
            headers={"X-CSRF-Token": self.csrf()},
        )
        self.assertEqual(response.status_code, 200)
        note_id = response.get_json()["id"]

        response = self.client.post(
            f"/tasks/{task_id}/board/layout",
            json={"items": [
                {"id": note_id, "x": 550, "y": 430, "width": 300, "height": 210, "z_index": 10, "rotation": 0},
                {"id": image_board_id, "x": 180, "y": 160, "width": 260, "height": 190, "z_index": 11, "rotation": 90},
            ]},
            headers={"X-CSRF-Token": self.csrf()},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["saved"], 2)

        response = self.client.post(
            f"/tasks/{task_id}/board/strokes",
            json={
                "points": [[100, 100], [140, 130], [190, 170]],
                "color": "#e4493f",
                "end_color": "#3b82f6",
                "gradient_enabled": True,
                "gradient_angle": 45,
                "gradient_intensity": 0.8,
                "width": 12,
                "opacity": 0.7,
                "start_opacity": 1,
                "end_opacity": 0.25,
            },
            headers={"X-CSRF-Token": self.csrf()},
        )
        self.assertEqual(response.status_code, 200)
        self.assertIsInstance(response.get_json()["id"], int)

        response = self.client.post(
            f"/tasks/{task_id}/board/shapes",
            json={
                "shape_type": "circle",
                "color": "#22c55e",
                "x1": 12000,
                "y1": 8500,
                "x2": 12600,
                "y2": 9100,
                "stroke_width": 4,
            },
            headers={"X-CSRF-Token": self.csrf()},
        )
        self.assertEqual(response.status_code, 200)
        self.assertIsInstance(response.get_json()["id"], int)

        response = self.client.post(
            f"/tasks/{task_id}/board/pen-texts",
            json={
                "content": "Revisar o título\ne a posição do logo",
                "color": "#facc15",
                "x": 14000,
                "y": 9200,
                "font_size": 180,
            },
            headers={"X-CSRF-Token": self.csrf()},
        )
        self.assertEqual(response.status_code, 200)
        self.assertIsInstance(response.get_json()["id"], int)

        response = self.client.get(f"/tasks/{task_id}/board")
        self.assertEqual(response.status_code, 200)
        self.assertIn("Caneta".encode(), response.data)
        self.assertIn("Opacidade final".encode(), response.data)
        self.assertIn(b"data-rotate-right", response.data)
        self.assertIn(b'data-draw-tool="circle"', response.data)
        self.assertIn(b'data-draw-tool="text"', response.data)
        self.assertIn("Camada separada de formas".encode(), response.data)
        self.assertIn("Camada separada de textos da Caneta".encode(), response.data)
        self.assertIn(b"data-pen-text-editor", response.data)
        self.assertIn(b"data-image-menu", response.data)
        self.assertIn(b"gradient_intensity", response.data)

        with app.app_context():
            database = get_db()
            stroke = database.execute("SELECT * FROM board_strokes").fetchone()
            self.assertEqual(stroke["gradient_enabled"], 1)
            self.assertAlmostEqual(stroke["end_opacity"], 0.25)
            shape = database.execute("SELECT * FROM board_shapes").fetchone()
            self.assertEqual(shape["shape_type"], "circle")
            self.assertEqual(shape["color"], "#22c55e")
            self.assertEqual(shape["x1"], 12000)
            pen_text = database.execute("SELECT * FROM board_pen_texts").fetchone()
            self.assertEqual(pen_text["content"], "Revisar o título\ne a posição do logo")
            self.assertEqual(pen_text["color"], "#facc15")
            self.assertEqual(pen_text["x"], 14000)
            saved_note = database.execute("SELECT * FROM board_items WHERE id = ?", (note_id,)).fetchone()
            self.assertEqual(saved_note["x"], 550)
            saved_image = database.execute("SELECT * FROM board_items WHERE id = ?", (image_board_id,)).fetchone()
            self.assertEqual(saved_image["rotation"], 90)

        task_upload_folder = Path(os.environ["UPLOAD_DIR"]) / f"task_{task_id}"
        self.assertTrue(task_upload_folder.exists())
        response = self.client.get("/dashboard")
        self.assertEqual(response.status_code, 200)
        self.assertIn(b'title="Excluir tarefa"', response.data)

        self.client.post("/logout", data={"csrf_token": self.csrf()}, follow_redirects=True)
        response = self.client.post(
            "/login",
            data={
                "csrf_token": self.csrf(),
                "email": "ana@example.com",
                "password": "outra-senha",
            },
            follow_redirects=True,
        )
        self.assertEqual(response.status_code, 200)
        self.assertNotIn(b'title="Excluir tarefa"', response.data)
        response = self.client.post(
            f"/tasks/{task_id}/delete",
            data={"csrf_token": self.csrf()},
        )
        self.assertEqual(response.status_code, 403)
        with app.app_context():
            self.assertIsNotNone(
                get_db().execute("SELECT id FROM tasks WHERE id = ?", (task_id,)).fetchone()
            )

        self.client.post("/logout", data={"csrf_token": self.csrf()}, follow_redirects=True)
        response = self.client.post(
            "/login",
            data={
                "csrf_token": self.csrf(),
                "email": "admin@example.com",
                "password": "senha-segura",
            },
            follow_redirects=True,
        )
        self.assertEqual(response.status_code, 200)
        with app.app_context():
            self.assertEqual(
                get_db().execute("SELECT status FROM tasks WHERE id = ?", (task_id,)).fetchone()[0],
                "em_processo",
            )
        response = self.client.post(
            f"/tasks/{task_id}/delete",
            data={"csrf_token": self.csrf()},
            follow_redirects=True,
        )
        self.assertEqual(response.status_code, 200)
        self.assertIn("Tarefa removida".encode(), response.data)
        with app.app_context():
            self.assertEqual(get_db().execute("SELECT COUNT(*) FROM tasks").fetchone()[0], 0)
            self.assertEqual(get_db().execute("SELECT COUNT(*) FROM files").fetchone()[0], 0)
            self.assertEqual(get_db().execute("SELECT COUNT(*) FROM board_shapes").fetchone()[0], 0)
            self.assertEqual(get_db().execute("SELECT COUNT(*) FROM board_pen_texts").fetchone()[0], 0)
        self.assertFalse(task_upload_folder.exists())


if __name__ == "__main__":
    unittest.main()
