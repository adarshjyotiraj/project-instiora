"""MongoDB operations shared by the Streamlit staff screens.

There is deliberately no sample-data fallback: staff edits always reach the same
MongoDB used by the student API. Teacher writes re-check their assignments here.
"""

import math
import os
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

import bcrypt
import pandas as pd
from bson import ObjectId
from dotenv import load_dotenv
from pymongo import MongoClient, UpdateOne

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")
load_dotenv(ROOT.parent / ".env")
load_dotenv(ROOT.parent / "server" / ".env")
IST = timezone(timedelta(hours=5, minutes=30))


def today():
    return datetime.now(IST).date()


def day_start(value):
    if isinstance(value, datetime):
        value = value.date()
    if not isinstance(value, date):
        raise ValueError("Choose a valid date.")
    return datetime.combine(value, time.min, tzinfo=timezone.utc)


def day_end(value):
    return day_start(value) + timedelta(days=1) - timedelta(milliseconds=1)


def connect():
    uri = os.getenv("MONGO_URI", "mongodb://127.0.0.1:27017/instiora_erp")
    client = MongoClient(uri, serverSelectionTimeoutMS=3000, connectTimeoutMS=3000)
    client.admin.command("ping")
    return client.get_default_database(default="instiora_erp")


def login(db, role, identifier, password):
    if not identifier.strip() or not password:
        return None
    collection = db.teachers if role == "Teacher" else db.admins
    key = "employeeId" if role == "Teacher" else "username"
    account = collection.find_one({key: identifier.strip()})
    try:
        matches = account and bcrypt.checkpw(password.encode(), account["passwordHash"].encode())
    except (ValueError, KeyError, TypeError):
        matches = False
    if not matches:
        return None
    return {"id": str(account["_id"]), "name": account.get("name", identifier), "role": role}


def attendance_summary(records):
    present = sum(record.get("status") == "Present" for record in records)
    absent = sum(record.get("status") == "Absent" for record in records)
    total = present + absent
    # Round the count ratio to tenths of a percent before converting to float.
    tenths = (present * 1000 + total // 2) // total if total else 0
    return {"present": present, "absent": absent, "total": total,
            "percentage": tenths / 10}


def dashboard_data(db, batch=None):
    students = list(db.students.find({"batch": batch} if batch else {}, {"passwordHash": 0}))
    identifiers = [student["_id"] for student in students]
    records = list(db.attendancerecords.find({"student": {"$in": identifiers},
                                              "date": {"$lte": day_end(today())}}))
    subjects = {str(subject["_id"]): subject for subject in db.subjects.find()}
    by_student = {}
    for record in records:
        by_student.setdefault(str(record["student"]), []).append(record)
    risk = []
    batch_rows = []
    for student in students:
        summary = attendance_summary(by_student.get(str(student["_id"]), []))
        if summary["total"] and summary["present"] * 100 < 75 * summary["total"]:
            risk.append({"Student": student["name"], "Roll no.": student["rollNo"],
                         "Batch": student["batch"], "Section": student["section"],
                         "Attendance %": summary["percentage"]})
    for current_batch in sorted({student["batch"] for student in students}):
        ids = {student["_id"] for student in students if student["batch"] == current_batch}
        summary = attendance_summary([record for record in records if record["student"] in ids])
        batch_rows.append({"Batch": current_batch, "Attendance %": summary["percentage"],
                           "Recorded classes": summary["total"]})
    subject_rows = []
    for subject_id, subject in subjects.items():
        summary = attendance_summary([record for record in records if str(record["subject"]) == subject_id])
        subject_rows.append({"Subject": subject["name"], "Attendance %": summary["percentage"],
                             "Recorded classes": summary["total"]})
    return {"students": students, "summary": attendance_summary(records), "at_risk": risk,
            "by_batch": batch_rows, "by_subject": subject_rows}


def teacher_assignments(db, teacher_id):
    teacher = db.teachers.find_one({"_id": ObjectId(teacher_id)})
    if not teacher:
        raise ValueError("This teacher account no longer exists. Please sign in again.")
    subjects = list(db.subjects.find({"_id": {"$in": teacher.get("subjects", [])}}).sort("name", 1))
    slots = list(db.timetableslots.find({"teacher": teacher["_id"],
                                       "subject": {"$in": teacher.get("subjects", [])}}))
    return teacher, subjects, slots


def assigned_students(db, teacher_id, subject_id, batch, section=None):
    _, subjects, slots = teacher_assignments(db, teacher_id)
    subject_id = ObjectId(subject_id)
    if subject_id not in {subject["_id"] for subject in subjects}:
        raise ValueError("You can only manage your assigned subjects.")
    sections = {slot["section"] for slot in slots if slot["subject"] == subject_id
                and slot["batch"] == batch and (section is None or slot["section"] == section)}
    if not sections:
        raise ValueError("This class and subject are not assigned to you.")
    return list(db.students.find({"batch": batch, "section": {"$in": sorted(sections)}},
                                 {"passwordHash": 0}).sort("rollNo", 1))


def save_attendance(db, teacher_id, subject_id, batch, section, chosen_date, rows):
    if chosen_date > today():
        raise ValueError("Attendance can only be marked for today or a past date.")
    students = assigned_students(db, teacher_id, subject_id, batch, section)
    eligible = {str(student["_id"]) for student in students}
    if not rows or {str(row["student"]) for row in rows} != eligible or len(rows) != len(eligible):
        raise ValueError("The class list changed. Reload this page and review every student.")
    writes = []
    for row in rows:
        if row.get("status") not in {"Present", "Absent"}:
            raise ValueError("Every student must be marked Present or Absent.")
        key = {"student": ObjectId(row["student"]), "subject": ObjectId(subject_id),
               "date": day_start(chosen_date)}
        writes.append(UpdateOne(key, {"$set": {**key, "status": row["status"],
                                                "markedBy": ObjectId(teacher_id)}}, upsert=True))
    if writes:
        db.attendancerecords.bulk_write(writes)
    return len(writes)


def save_marks(db, teacher_id, subject_id, batch, exam, maximum, rows):
    if not exam.strip() or len(exam.strip()) > 100:
        raise ValueError("Enter an examination name of 1–100 characters.")
    if not math.isfinite(float(maximum)) or maximum <= 0:
        raise ValueError("Maximum marks must be greater than zero.")
    eligible = {str(student["_id"]) for student in assigned_students(db, teacher_id, subject_id, batch)}
    seen = set()
    writes = []
    for row in rows:
        student_id = str(row["student"])
        if student_id not in eligible or student_id in seen:
            raise ValueError("You can only enter marks for students in your assigned classes.")
        seen.add(student_id)
        value = row.get("obtained")
        if value is None or pd.isna(value):
            continue
        value = float(value)
        if not math.isfinite(value) or value < 0 or value > maximum:
            raise ValueError("Obtained marks must be between zero and the maximum marks.")
        key = {"student": ObjectId(student_id), "subject": ObjectId(subject_id), "exam": exam.strip()}
        writes.append(UpdateOne(key, {"$set": {**key, "obtained": value, "max": maximum}}, upsert=True))
    if not writes:
        raise ValueError("Enter at least one mark before saving.")
    db.marks.bulk_write(writes)
    return len(writes)


def save_syllabus(db, teacher_id, subject_id, title, topics, link):
    _, subjects, _ = teacher_assignments(db, teacher_id)
    if ObjectId(subject_id) not in {subject["_id"] for subject in subjects}:
        raise ValueError("You can only edit syllabus for your assigned subjects.")
    if not title.strip() or not topics:
        raise ValueError("Enter a title and at least one topic.")
    if link and not link.startswith(("https://", "http://")):
        raise ValueError("Use a complete http:// or https:// resource link, or leave it empty.")
    db.syllabuses.update_one({"subject": ObjectId(subject_id)}, {"$set": {
        "subject": ObjectId(subject_id), "title": title.strip(), "topics": topics, "link": link.strip()}}, upsert=True)
