"""Exercise real staff forms and student API against an isolated copy of the seed.

Run from staff/: ../.venv/Scripts/python verify_ui.py. Requires seeded MongoDB,
the server's installed Node dependencies, and permission to create a test DB.
The API starts on a free port. All temporary records and the API are removed.
"""

import hashlib
import json
import os
from datetime import datetime, timedelta
from pathlib import Path
import shutil
import socket
import subprocess
import time
from urllib.parse import urlsplit, urlunsplit
from urllib.request import Request, urlopen
from uuid import uuid4

from bson import json_util
from bson import ObjectId
import streamlit as st
from streamlit.testing.v1 import AppTest

from data import attendance_summary, connect, dashboard_data, day_end, today

ROOT = Path(__file__).resolve().parent


def fingerprint(db):
    data = {name: list(db[name].find().sort("_id", 1))
            for name in sorted(db.list_collection_names())}
    return hashlib.sha256(json_util.dumps(data, sort_keys=True).encode()).hexdigest()


def widget(at, kind, label):
    return next(item for item in getattr(at, kind) if item.label == label)


def healthy(at):
    assert not at.exception, [item.message for item in at.exception]


def click(at, label):
    widget(at, "button", label).click().run()
    healthy(at)


def navigate(at, page):
    widget(at, "radio", "Navigation").set_value(page).run()
    healthy(at)
    assert not at.error, [item.value for item in at.error]


def input_text(at, label, value, kind="text_input"):
    widget(at, kind, label).input(value)


def edit_table(at, changes):
    # AppTest reads editors but cell edits use their native session-state payload.
    assert len(at.data_editor) == 1
    at.session_state[at.data_editor[0].proto.id] = {
        "edited_rows": changes, "added_rows": [], "deleted_rows": []}


def sign_in(role, identifier, password):
    at = AppTest.from_file(str(ROOT / "app.py"), default_timeout=30).run()
    healthy(at)
    widget(at, "radio", "Sign in as").set_value(role)
    input_text(at, "Employee ID / username", identifier)
    input_text(at, "Password", password)
    click(at, "Sign in →")
    return at


class StudentAPI:
    def __init__(self, db_uri):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        self.url = f"http://127.0.0.1:{port}/api"
        env = dict(os.environ, MONGO_URI=db_uri, PORT=str(port),
                   JWT_SECRET="isolated-staff-ui-verification-secret")
        self.log = open(ROOT.parent / ".runtime" / "staff-ui-api.log", "w", encoding="utf-8")
        self.process = subprocess.Popen([shutil.which("node"), "server.js"],
            cwd=ROOT.parent / "server", env=env, stdout=self.log, stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        for _ in range(100):
            try:
                assert self.request("/health")["status"] == "ok"
                break
            except OSError:
                if self.process.poll() is not None:
                    raise AssertionError("Temporary student API failed; see .runtime/staff-ui-api.log")
                time.sleep(.1)
        else:
            raise AssertionError("Temporary student API did not become healthy")

    def request(self, path, token=None, body=None):
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        request = Request(self.url + path, headers=headers,
                          data=json.dumps(body).encode() if body is not None else None)
        with urlopen(request, timeout=10) as response:
            return json.load(response)

    def token(self, admission):
        return self.request("/auth/login", body={"admissionNo": admission, "password": "demo123"})["token"]

    def close(self):
        self.process.terminate()
        self.process.wait(timeout=10)
        self.log.close()


def compare_attendance(db, api):
    for admission in ["S001", "S010", "S030"]:
        student = db.students.find_one({"admissionNo": admission})
        records = list(db.attendancerecords.find({"student": student["_id"], "date": {"$lte": day_end(today())}}))
        staff = attendance_summary(records)
        token = api.token(admission)
        response = api.request("/attendance", token)
        assert [response[key] for key in ["present", "absent", "total", "overall"]] == [staff[key] for key in ["present", "absent", "total", "percentage"]]
        for row in response["subjects"]:
            own = attendance_summary([record for record in records if str(record["subject"]) == row["subject"]["_id"]])
            assert [row[key] for key in ["present", "absent", "total", "percentage"]] == list(own.values())
        assert api.request("/dashboard", token)["attendance"]["overall"] == staff["percentage"]
        print(f"PASS: {admission} staff/API attendance {staff['present']}/{staff['total']} = {staff['percentage']}%")
    # Explicit half-tenth edge, where Python's round() disagrees with JavaScript.
    student = db.students.find_one({"admissionNo": "S030"})
    original = list(db.attendancerecords.find({"student": student["_id"]}))
    db.attendancerecords.delete_many({"student": student["_id"]})
    records = [{"student": student["_id"], "subject": db.subjects.find_one()["_id"],
                "date": datetime(2025, 1, 1) + timedelta(days=i),
                "status": "Present" if i < 9 else "Absent"} for i in range(16)]
    db.attendancerecords.insert_many(records)
    assert attendance_summary(records)["percentage"] == api.request("/attendance", api.token("S030"))["overall"] == 56.3
    db.attendancerecords.delete_many({"student": student["_id"]})
    db.attendancerecords.insert_many(original)
    print("PASS: staff/API 9 of 16 half-tenth rounding edge = 56.3%")


def verify_teacher(db, api):
    for role, identifier, password in [("Teacher", "T001", "wrong"), ("Admin", "T001", "demo123"), ("Teacher", "admin", "admin123")]:
        denied = sign_in(role, identifier, password)
        assert denied.error and "user" not in denied.session_state
    at = sign_in("Teacher", "T001", "demo123")
    assert at.session_state["user"]["role"] == "Teacher"
    assert widget(at, "radio", "Navigation").options == ["Mark Attendance", "Enter Marks", "Syllabus"]
    teacher = db.teachers.find_one({"employeeId": "T001"})
    todays_slot = db.timetableslots.find_one({"teacher": teacher["_id"], "day": today().strftime("%a")})
    if todays_slot:
        for label, field in [("Subject", "subject"), ("Batch", "batch"), ("Section", "section")]:
            widget(at, "selectbox", label).set_value(todays_slot[field]).run()
    frame = at.data_editor[0].value
    student = db.students.find_one({"_id": ObjectId(frame.iloc[0]["student"])})
    subject = widget(at, "selectbox", "Subject").value
    date = widget(at, "date_input", "Attendance date").value
    key = {"student": student["_id"], "subject": subject, "date": datetime.combine(date, datetime.min.time())}
    count_before = db.attendancerecords.count_documents({})
    edit_table(at, {0: {"Status": "Absent"}})
    click(at, "Save attendance")
    assert at.success and db.attendancerecords.find_one(key)["status"] == "Absent"
    count_after = db.attendancerecords.count_documents({})
    assert count_after >= count_before
    edit_table(at, {0: {"Status": "Present"}})
    click(at, "Save attendance")
    assert db.attendancerecords.find_one(key)["status"] == "Present"
    assert db.attendancerecords.count_documents({}) == count_after
    token = api.token(student["admissionNo"])
    response = api.request("/attendance", token)
    assert next(row for row in response["history"] if row["subject"]["_id"] == str(subject) and row["date"][:10] == date.isoformat())["status"] == "Present"
    dashboard = api.request("/dashboard", token)
    slots = [slot for slot in dashboard["todaySchedule"] if slot["subject"]["_id"] == str(subject)]
    assert (slots or not todays_slot) and all(slot["status"] == "Present" for slot in slots)
    # An update from another open form must not silently discard a pending edit.
    second_student = ObjectId(at.data_editor[0].value.iloc[1]["student"])
    edit_table(at, {0: {"Status": "Absent"}})
    db.attendancerecords.update_one({**key, "student": second_student}, {"$set": {"status": "Absent"}})
    click(at, "Save attendance")
    assert at.error and not at.success
    assert db.attendancerecords.find_one(key)["status"] == "Present"
    assert at.data_editor[0].value.iloc[1]["Status"] == "Absent"
    edit_table(at, {0: {"Status": "Absent"}})
    click(at, "Save attendance")
    assert at.success and db.attendancerecords.find_one(key)["status"] == "Absent"
    navigate(at, "Enter Marks")
    for exam, maximum in [("Unit Test 1", 25), ("Mid Sem", 50), ("End Sem", 100)]:
        widget(at, "selectbox", "Examination").set_value(exam).run()
        row = at.data_editor[0].value.iloc[0]
        marks = db.marks.find_one({"student": ObjectId(row["student"]),
                                  "subject": widget(at, "selectbox", "Subject").value, "exam": exam})
        assert widget(at, "number_input", "Maximum marks").value == maximum
        assert row["Obtained"] == marks["obtained"]
    frame = at.data_editor[0].value
    mark_class = {"subject": widget(at, "selectbox", "Subject").value, "exam": "End Sem"}
    first_mark = {**mark_class, "student": ObjectId(frame.iloc[0]["student"])}
    second_mark = {**mark_class, "student": ObjectId(frame.iloc[1]["student"])}
    edit_table(at, {0: {"Obtained": 1.0}})
    db.marks.update_one(second_mark, {"$set": {"obtained": 2.0, "max": 110}})
    # The maximum displayed comes from the first matching saved mark.
    db.marks.update_many(mark_class, {"$set": {"max": 110}})
    click(at, "Save marks")
    assert at.error and not at.success
    assert db.marks.find_one(first_mark)["obtained"] == frame.iloc[0]["Obtained"]
    assert at.data_editor[0].value.iloc[1]["Obtained"] == 2.0
    assert widget(at, "number_input", "Maximum marks").value == 110
    widget(at, "selectbox", "Examination").set_value("Other").run()
    input_text(at, "Examination name", "  Unit Test 1  ")
    at.run()
    assert widget(at, "number_input", "Maximum marks").value == 25
    assert at.data_editor[0].value["Obtained"].notna().all()
    input_text(at, "Examination name", "UI verification")
    at.run()
    healthy(at)
    score_student = at.data_editor[0].value.iloc[0]["student"]
    click(at, "Save marks")
    assert at.error and not db.marks.find_one({"exam": "UI verification"})
    edit_table(at, {0: {"Obtained": 42.5}})
    click(at, "Save marks")
    marks_key = {"student": ObjectId(score_student), "subject": widget(at, "selectbox", "Subject").value, "exam": "UI verification"}
    assert db.marks.count_documents({"exam": "UI verification"}) == 1
    assert db.marks.find_one(marks_key)["obtained"] == 42.5
    edit_table(at, {0: {"Obtained": 45}})
    click(at, "Save marks")
    assert db.marks.count_documents({"exam": "UI verification"}) == 1
    assert db.marks.find_one(marks_key)["obtained"] == 45
    for invalid in [-1, 51]:
        edit_table(at, {0: {"Obtained": invalid}})
        click(at, "Save marks")
        assert at.error and db.marks.find_one(marks_key)["obtained"] == 45
    score_admission = db.students.find_one({"_id": marks_key["student"]})["admissionNo"]
    assert next(row for row in api.request("/marks", api.token(score_admission)) if row["exam"] == "UI verification")["percentage"] == 90
    navigate(at, "Syllabus")
    input_text(at, "Syllabus title", "")
    click(at, "Save syllabus")
    assert at.error
    input_text(at, "Syllabus title", "UI verified syllabus")
    input_text(at, "Topics · one per line", "First topic\nSecond topic", "text_area")
    input_text(at, "Resource link (optional)", "javascript:invalid")
    click(at, "Save syllabus")
    assert at.error
    input_text(at, "Resource link (optional)", "https://example.com/course")
    click(at, "Save syllabus")
    assert at.success
    assert next(row for row in api.request("/syllabus", token) if row["title"] == "UI verified syllabus")["topics"] == ["First topic", "Second topic"]
    input_text(at, "Syllabus title", "UI verified syllabus updated")
    click(at, "Save syllabus")
    syllabus_key = {"subject": widget(at, "selectbox", "Subject").value}
    assert db.syllabuses.count_documents(syllabus_key) == 1
    db.syllabuses.update_one(syllabus_key, {"$set": {"title": "Syllabus revised in another session"}})
    input_text(at, "Syllabus title", "Pending syllabus edit")
    click(at, "Save syllabus")
    assert at.error and not at.success
    assert widget(at, "text_input", "Syllabus title").value == "Syllabus revised in another session"
    assert db.syllabuses.find_one(syllabus_key)["title"] == "Syllabus revised in another session"
    click(at, "Sign out")
    assert "user" not in at.session_state and widget(at, "radio", "Sign in as")
    print("PASS: rejected logins/roles; teacher menus/logout; actual editor attendance/marks upserts, invalid marks, syllabus validation; all student API propagation")


def verify_admin(db, api):
    at = sign_in("Admin", "admin", "admin123")
    assert widget(at, "radio", "Navigation").options == ["Dashboard", "Students", "Timetable", "Calendar", "Circulars", "Institute"]
    for batch in ["All batches"] + sorted(db.students.distinct("batch")):
        widget(at, "selectbox", "Batch").set_value(batch).run()
        expected = dashboard_data(db, None if batch == "All batches" else batch)
        assert [item.value for item in at.metric] == [str(len(expected["students"])), f"{expected['summary']['percentage']:.1f}%", str(len(expected["at_risk"]))]
        assert len(at.get("plotly_chart")) == 2
        if expected["at_risk"]:
            assert len(at.dataframe[0].value) == len(expected["at_risk"])
        else:
            assert at.success
    navigate(at, "Students")
    known = db.students.find_one({"admissionNo": "S001"})
    for field in ["admissionNo", "rollNo", "enrollmentId", "name", "batch", "section"]:
        input_text(at, "Search students", known[field])
        at.run()
        healthy(at)
        assert known["admissionNo"] in at.dataframe[0].value["Admission no."].tolist()
    input_text(at, "Search students", "no-such-student-xyz")
    at.run()
    assert at.info and not at.dataframe
    navigate(at, "Timetable")
    widget(at, "selectbox", "View batch").set_value("BCA 2024").run()
    assert set(at.dataframe[0].value["Batch"]) == {"BCA 2024"}
    before = db.timetableslots.count_documents({})
    click(at, "Add slot")
    assert at.error and db.timetableslots.count_documents({}) == before
    input_text(at, "Room", "UI-101")
    widget(at, "time_input", "Start time").set_value(datetime.strptime("11:00", "%H:%M").time())
    widget(at, "time_input", "End time").set_value(datetime.strptime("10:00", "%H:%M").time())
    click(at, "Add slot")
    assert at.error and db.timetableslots.count_documents({}) == before
    widget(at, "time_input", "Start time").set_value(datetime.strptime("09:00", "%H:%M").time())
    widget(at, "time_input", "End time").set_value(datetime.strptime("10:00", "%H:%M").time())
    click(at, "Add slot")
    assert at.error and db.timetableslots.count_documents({}) == before
    widget(at, "number_input", "Period").set_value(12)
    widget(at, "time_input", "Start time").set_value(datetime.strptime("18:00", "%H:%M").time())
    widget(at, "time_input", "End time").set_value(datetime.strptime("19:00", "%H:%M").time())
    click(at, "Add slot")
    assert at.success and db.timetableslots.count_documents({}) == before + 1
    added = db.timetableslots.find_one({"room": "UI-101"})
    slot_student = db.students.find_one({"batch": added["batch"], "section": added["section"]})
    assert any(row["_id"] == str(added["_id"]) for row in api.request("/timetable", api.token(slot_student["admissionNo"])))
    widget(at, "selectbox", "Slot to delete").set_value(str(added["_id"])).run()
    assert widget(at, "button", "Delete slot").disabled
    at.checkbox[0].check().run()
    # Select a different record by its raw ID; checked confirmation must not transfer.
    old_id = str(next(row for row in db.timetableslots.find() if row["_id"] != added["_id"] and row["batch"] == "BCA 2024")["_id"])
    widget(at, "selectbox", "Slot to delete").set_value(old_id).run()
    assert widget(at, "button", "Delete slot").disabled
    widget(at, "selectbox", "Slot to delete").set_value(str(added["_id"])).run()
    at.checkbox[0].check().run()
    click(at, "Delete slot")
    assert not db.timetableslots.find_one({"_id": added["_id"]})
    assert not any(row["_id"] == str(added["_id"]) for row in api.request("/timetable", api.token(slot_student["admissionNo"])))
    navigate(at, "Calendar")
    before = db.calendarentries.count_documents({})
    click(at, "Add entry")
    assert at.error and db.calendarentries.count_documents({}) == before
    input_text(at, "Title", "UI verified holiday")
    click(at, "Add entry")
    assert at.success and db.calendarentries.count_documents({}) == before + 1
    added = db.calendarentries.find_one({"title": "UI verified holiday"})
    token = api.token("S001")
    assert any(row["title"] == added["title"] for row in api.request("/calendar", token))
    widget(at, "selectbox", "Entry to delete").set_value(str(added["_id"])).run()
    assert widget(at, "button", "Delete entry").disabled
    at.checkbox[0].check().run()
    click(at, "Delete entry")
    assert db.calendarentries.count_documents({}) == before
    assert not any(row["_id"] == str(added["_id"]) for row in api.request("/calendar", token))
    for kind in ["event", "exam"]:
        input_text(at, "Title", "UI verified " + kind)
        widget(at, "selectbox", "Type").set_value(kind)
        click(at, "Add entry")
        assert db.calendarentries.find_one({"title": "UI verified " + kind})["type"] == kind
    navigate(at, "Circulars")
    before = db.circulars.count_documents({})
    click(at, "Publish update")
    assert at.error
    input_text(at, "Title", "UI verified notice")
    input_text(at, "Message", "This notice was submitted through the Streamlit form.", "text_area")
    click(at, "Publish update")
    assert at.success and db.circulars.count_documents({}) == before + 1
    added = db.circulars.find_one({"title": "UI verified notice"})
    assert any(row["title"] == added["title"] for row in api.request("/circulars", token))
    widget(at, "selectbox", "Update to delete").set_value(str(added["_id"])).run()
    assert widget(at, "button", "Delete update").disabled
    at.checkbox[0].check().run()
    click(at, "Delete update")
    assert db.circulars.count_documents({}) == before
    assert not any(row["_id"] == str(added["_id"]) for row in api.request("/circulars", token))
    for kind in ["news", "event"]:
        input_text(at, "Title", "UI verified " + kind)
        input_text(at, "Message", "A verified " + kind, "text_area")
        widget(at, "selectbox", "Category").set_value(kind)
        click(at, "Publish update")
        assert db.circulars.find_one({"title": "UI verified " + kind})["type"] == kind
    navigate(at, "Institute")
    original = db.institutes.find_one()
    input_text(at, "College name", "")
    click(at, "Save contact details")
    assert at.error and db.institutes.find_one() == original
    input_text(at, "College name", original["name"])
    input_text(at, "Email", "invalid")
    click(at, "Save contact details")
    assert at.error and db.institutes.find_one() == original
    input_text(at, "Email", "office@example.edu")
    input_text(at, "Website", "invalid")
    click(at, "Save contact details")
    assert at.error and db.institutes.find_one() == original
    input_text(at, "College name", "UI verified College")
    input_text(at, "Website", "https://example.edu")
    click(at, "Save contact details")
    assert at.success
    assert api.request("/institute", token)["name"] == "UI verified College"
    assert db.institutes.count_documents({}) == 1
    db.institutes.update_one({"_id": original["_id"]}, {"$set": {"email": "another@example.edu"}})
    input_text(at, "Email", "pending@example.edu")
    click(at, "Save contact details")
    assert at.error and not at.success
    assert widget(at, "text_input", "Email").value == "another@example.edu"
    assert api.request("/institute", token)["email"] == "another@example.edu"
    click(at, "Sign out")
    assert "user" not in at.session_state
    print("PASS: admin role/logout, dashboard batch metrics, six student searches/no result, timetable validation/conflicts/add/delete, calendar and circular required fields/add/delete, institute validation/upsert/student API")


def verify_empty_states(db):
    for name in ["students", "timetableslots", "attendancerecords", "marks", "calendarentries", "circulars", "syllabuses", "institutes"]:
        db[name].delete_many({})
    at = sign_in("Admin", "admin", "admin123")
    for page in ["Dashboard", "Students", "Timetable", "Calendar", "Circulars", "Institute"]:
        navigate(at, page)
        assert at.info, page
    input_text(at, "College name", "Empty-state College")
    input_text(at, "Phone", "+91 1234567890")
    input_text(at, "Email", "hello@example.edu")
    input_text(at, "Address", "Fictional address", "text_area")
    click(at, "Save contact details")
    assert at.success and not at.info
    assert db.institutes.count_documents({}) == 1
    at = sign_in("Teacher", "T001", "demo123")
    for page in ["Mark Attendance", "Enter Marks", "Syllabus"]:
        navigate(at, page)
        assert at.info
    input_text(at, "Syllabus title", "New syllabus")
    input_text(at, "Topics · one per line", "New topic", "text_area")
    click(at, "Save syllabus")
    assert at.success and not at.info
    assert db.syllabuses.count_documents({}) == 1
    teacher = db.teachers.find_one({"employeeId": "T001"})
    db.teachers.update_one({"_id": teacher["_id"]}, {"$set": {"subjects": []}})
    at.run()
    healthy(at)
    assert at.info
    print("PASS: all admin empty states, institute creation, no teacher timetable or subject assignments")


def main():
    seeded = connect()
    before = fingerprint(seeded)
    original_uri = os.environ.get("MONGO_URI", "mongodb://127.0.0.1:27017/instiora_erp")
    temporary_name = "instiora_staff_ui_" + uuid4().hex
    db = seeded.client[temporary_name]
    uri_parts = urlsplit(original_uri)
    temporary_uri = urlunsplit(uri_parts._replace(path="/" + temporary_name))
    api = None
    try:
        for name in seeded.list_collection_names():
            docs = list(seeded[name].find())
            if docs:
                db[name].insert_many(docs)
            for index in seeded[name].list_indexes():
                if index["name"] != "_id_":
                    db[name].create_index(list(index["key"].items()), **{key: value for key, value in index.items() if key not in {"v", "key", "ns"}})
        os.environ["MONGO_URI"] = temporary_uri
        st.cache_resource.clear()
        (ROOT.parent / ".runtime").mkdir(exist_ok=True)
        api = StudentAPI(temporary_uri)
        compare_attendance(db, api)
        verify_teacher(db, api)
        verify_admin(db, api)
        verify_empty_states(db)
    finally:
        if api:
            api.close()
        st.cache_resource.clear()
        os.environ["MONGO_URI"] = original_uri
        seeded.client.drop_database(temporary_name)
        assert fingerprint(seeded) == before, "The original seeded database changed during staff verification"
        print("PASS: original seeded DB fingerprint unchanged; temporary DB and API removed")


if __name__ == "__main__":
    main()
