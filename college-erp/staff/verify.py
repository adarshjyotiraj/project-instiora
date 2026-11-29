"""Run staff permission/write checks in a temporary DB, then navigate both roles.

Run after `npm run seed` from staff/: ../.venv/Scripts/python verify.py (Windows)
or ../.venv/bin/python verify.py (macOS/Linux). The seeded database is read-only
throughout these checks; writes go to a uniquely named temporary database.
"""

from datetime import timedelta
from pathlib import Path
from uuid import uuid4

from data import (assigned_students, attendance_summary, connect, login,
                  save_attendance, save_marks, save_syllabus, teacher_assignments, today)


def rejects(action):
    try:
        action()
    except ValueError:
        return
    raise AssertionError("A forbidden or invalid staff write was accepted")


def verify_helpers():
    seeded = connect()
    assert login(seeded, "Teacher", "T001", "demo123"), "Seed the demo teacher first"
    assert login(seeded, "Admin", "admin", "admin123"), "Seed the demo admin first"
    assert login(seeded, "Teacher", "T001", "wrong-password") is None
    assert login(seeded, "Admin", "T001", "demo123") is None
    assert attendance_summary([{"status": s} for s in ["Present", "Absent", "NotMarked", "NoLecture"]]) == {
        "present": 1, "absent": 1, "total": 2, "percentage": 50.0}
    assert attendance_summary([])["total"] == 0
    temporary_name = f"instiora_staff_check_{uuid4().hex}"
    db = seeded.client[temporary_name]
    try:
        for name in ["students", "teachers", "subjects", "timetableslots"]:
            docs = list(seeded[name].find())
            if docs:
                db[name].insert_many(docs)
        db.attendancerecords.create_index([("student", 1), ("subject", 1), ("date", 1)], unique=True)
        db.marks.create_index([("student", 1), ("subject", 1), ("exam", 1)], unique=True)
        db.syllabuses.create_index("subject", unique=True)
        teacher = db.teachers.find_one({"employeeId": "T001"})
        _, subjects, slots = teacher_assignments(db, str(teacher["_id"]))
        slot = slots[0]
        subject, batch, section = slot["subject"], slot["batch"], slot["section"]
        students = assigned_students(db, teacher["_id"], subject, batch, section)
        rows = [{"student": str(student["_id"]), "status": "Absent" if i == 0 else "Present"}
                for i, student in enumerate(students)]
        count = save_attendance(db, teacher["_id"], subject, batch, section, today(), rows)
        assert count == len(students)
        save_attendance(db, teacher["_id"], subject, batch, section, today(), rows)
        assert db.attendancerecords.count_documents({}) == len(students), "Attendance upsert created duplicates"
        assert all(record["markedBy"] == teacher["_id"] for record in db.attendancerecords.find())
        rejects(lambda: save_attendance(db, teacher["_id"], subject, batch, section, today() + timedelta(days=1), rows))
        bad_rows = [{**row, "status": "Invalid"} if i == 0 else row for i, row in enumerate(rows)]
        rejects(lambda: save_attendance(db, teacher["_id"], subject, batch, section, today(), bad_rows))
        rejects(lambda: save_attendance(db, teacher["_id"], subject, batch, section, today(), rows[:-1]))
        other = db.teachers.find_one({"employeeId": "T002"})
        rejects(lambda: save_attendance(db, other["_id"], subject, batch, section, today(), rows))
        marks = [{"student": rows[0]["student"], "obtained": 42}]
        save_marks(db, teacher["_id"], subject, batch, "Verification", 50, marks)
        save_marks(db, teacher["_id"], subject, batch, "Verification", 50, marks)
        assert db.marks.count_documents({}) == 1, "Marks upsert created duplicates"
        for value in [-1, 51, float("inf")]:
            rejects(lambda value=value: save_marks(db, teacher["_id"], subject, batch, "Verification", 50,
                                                  [{"student": rows[0]["student"], "obtained": value}]))
        rejects(lambda: save_marks(db, teacher["_id"], subject, batch, "Verification", 0, marks))
        outsiders = list(db.students.find({"batch": {"$ne": batch}}))
        rejects(lambda: save_marks(db, teacher["_id"], subject, batch, "Verification", 50,
                                   [{"student": str(outsiders[0]["_id"]), "obtained": 30}]))
        rejects(lambda: save_marks(db, other["_id"], subject, batch, "Verification", 50, marks))
        save_syllabus(db, teacher["_id"], subject, "Verified outline", ["Unit I"], "")
        save_syllabus(db, teacher["_id"], subject, "Updated outline", ["Unit II"], "https://example.com")
        assert db.syllabuses.count_documents({}) == 1
        rejects(lambda: save_syllabus(db, other["_id"], subject, "Unauthorized", ["Unit"], ""))
        print("PASS: bcrypt logins, attendance formula, no duplicate writes, future dates, teacher ownership, marks validation, syllabus ownership")
    finally:
        seeded.client.drop_database(temporary_name)


def verify_pages():
    from streamlit.testing.v1 import AppTest

    app = str(Path(__file__).with_name("app.py"))
    for role, identifier, password, pages in [
        ("Admin", "admin", "admin123", ["Dashboard", "Students", "Timetable", "Calendar", "Circulars", "Institute"]),
        ("Teacher", "T001", "demo123", ["Mark Attendance", "Enter Marks", "Syllabus"]),
    ]:
        at = AppTest.from_file(app, default_timeout=30).run()
        assert not at.exception, f"Login page failed: {at.exception}"
        at.radio[0].set_value(role)
        at.text_input[0].input(identifier)
        at.text_input[1].input(password)
        at.button[0].click().run()
        assert not at.exception, f"{role} login failed: {at.exception}"
        assert at.session_state["user"]["role"] == role
        for page in pages:
            at.radio[0].set_value(page).run()
            assert not at.exception, f"{role} {page} failed: {at.exception}"
            assert not at.error, f"{role} {page} displayed errors: {[e.value for e in at.error]}"
            print(f"PASS: {role} / {page}")
        next(button for button in at.button if button.label == "Sign out").click().run()
        assert "user" not in at.session_state
    print("PASS: all staff screens and sign-out")


if __name__ == "__main__":
    verify_helpers()
    verify_pages()
