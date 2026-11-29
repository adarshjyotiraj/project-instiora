"""Verify staff attendance writes reach the student API, restoring all records.

Requires the demo seed and a running API. Run only against the local prototype:
this briefly changes today's attendance for one assigned class, then restores
the exact original documents in a finally block.
"""

import json
from urllib.request import Request, urlopen

from data import assigned_students, connect, day_start, save_attendance, today


def request(path, token=None, body=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    payload = json.dumps(body).encode() if body is not None else None
    with urlopen(Request(f"http://127.0.0.1:5000/api{path}", data=payload, headers=headers), timeout=10) as response:
        return json.load(response)


def verify():
    db = connect()
    student = db.students.find_one({"admissionNo": "S001"})
    teacher = db.teachers.find_one({"employeeId": "T001"})
    slots = list(db.timetableslots.find({"teacher": teacher["_id"], "batch": student["batch"], "section": student["section"]}))
    assert slots, "T001 must have an assigned class for S001"
    slot = next((slot for slot in slots if slot["day"] == today().strftime("%a")), slots[0])
    subject = slot["subject"]
    token = request("/auth/login", body={"admissionNo": "S001", "password": "demo123"})["token"]
    before = request("/attendance", token)
    students = assigned_students(db, teacher["_id"], subject, student["batch"], student["section"])
    query = {"student": {"$in": [row["_id"] for row in students]}, "subject": subject, "date": day_start(today())}
    original = list(db.attendancerecords.find(query))
    existing_for_student = next((record for record in original if record["student"] == student["_id"]), None)
    expected_total = before["total"] + (0 if existing_for_student and existing_for_student["status"] in {"Present", "Absent"} else 1)
    try:
        rows = [{"student": str(row["_id"]), "status": "Absent" if row["_id"] == student["_id"] else "Present"} for row in students]
        save_attendance(db, teacher["_id"], subject, student["batch"], student["section"], today(), rows)
        after_absent = request("/attendance", token)
        assert after_absent["total"] == expected_total
        matching = [row for row in after_absent["history"] if row["subject"]["_id"] == str(subject) and row["date"][:10] == today().isoformat()]
        assert len(matching) == 1 and matching[0]["status"] == "Absent"
        for row in rows:
            row["status"] = "Present"
        save_attendance(db, teacher["_id"], subject, student["batch"], student["section"], today(), rows)
        after_present = request("/attendance", token)
        assert after_present["total"] == expected_total
        assert after_present["present"] == after_absent["present"] + 1
        assert after_present["absent"] == after_absent["absent"] - 1
        dashboard = request("/dashboard", token)
        assert dashboard["attendance"]["overall"] == after_present["overall"]
        today_slot = next((row for row in dashboard["todaySchedule"] if row["subject"]["_id"] == str(subject)), None)
        if today_slot:
            assert today_slot["status"] == "Present"
        assert db.attendancerecords.count_documents(query) == len(students)
        print(f"PASS: teacher save -> student API + dashboard; Absent {after_absent['overall']}% -> Present {after_present['overall']}%; no duplicates")
    finally:
        db.attendancerecords.delete_many(query)
        if original:
            db.attendancerecords.insert_many(original)
        restored = request("/attendance", token)
        assert restored == before, "Restoration must match the exact baseline API response"
        print("PASS: exact original attendance records restored and API baseline confirmed")


if __name__ == "__main__":
    verify()
