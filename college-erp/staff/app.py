"""Instiora staff workspace: teachers and administrators share the ERP database."""

from datetime import datetime

import pandas as pd
import plotly.express as px
import streamlit as st
from bson import ObjectId
from pymongo.errors import PyMongoError

from data import (assigned_students, connect, dashboard_data, day_start, login,
                  save_attendance, save_marks, save_syllabus, teacher_assignments, today)

st.set_page_config(page_title="Instiora · Staff workspace", page_icon="🎓", layout="wide",
                   initial_sidebar_state="expanded")
st.markdown("""
<style>
  .stApp { background: #f7f8fc; }
  [data-testid="stSidebar"] { background: white; border-right: 1px solid #e9eaf2; }
  .block-container { padding-top: 2.2rem; padding-bottom: 3rem; max-width: 1440px; }
  h1 { font-size: 2rem !important; letter-spacing: -.05em; font-weight: 750 !important; }
  h2 { font-size: 1.25rem !important; letter-spacing: -.02em; }
  h3 { font-size: 1.1rem !important; }
  [data-testid="stMetric"] { background: white; border: 1px solid #e9eaf2; border-radius: 14px; padding: 1.1rem 1.25rem; }
  [data-testid="stMetricLabel"] { color: #6e7787; }
  [data-testid="stMetricValue"] { font-size: 2rem; font-weight: 700; }
  .brand { display: flex; gap: 10px; align-items: center; margin-bottom: 5px; }
  .brand-icon { color: white; background: #7161ef; border-radius: 12px; padding: 9px 13px; font-size: 23px; font-weight: 700; }
  .brand-name { color: #182230; font-size: 26px; font-weight: 750; letter-spacing: -.04em; }
  .eyebrow { color: #7161ef; font-size: .73rem; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; margin: 1.7rem 0 .5rem; }
  .intro { color: #6e7787; margin: -.4rem 0 1.7rem; }
  .st-key-login { background: white; border: 1px solid #e9eaf2; border-radius: 20px; padding: 28px; }
  [data-testid="stForm"] { border-radius: 14px; }
  button[kind="primary"] { border-radius: 9px; }
  [data-testid="stSidebar"] [data-testid="stRadio"] label { padding: .3rem 0; }
</style>
""", unsafe_allow_html=True)


@st.cache_resource
def database():
    return connect()


def brand():
    st.markdown('<div class="brand"><span class="brand-icon">i</span><span class="brand-name">instiora<span style="color:#7161ef">.</span></span></div>', unsafe_allow_html=True)


def title(heading, description):
    st.title(heading)
    st.markdown(f'<div class="intro">{description}</div>', unsafe_allow_html=True)


def empty(message):
    st.info(message, icon="ℹ️")


def flash(message):
    st.session_state["flash"] = message
    st.rerun()


def form_data_changed(form, selection, data):
    key = f"{form}_loaded_data"
    previous = st.session_state.get(key)
    st.session_state[key] = (selection, data)
    return previous is not None and previous[0] == selection and previous[1] != data


def login_screen(db):
    left, center, right = st.columns([1, 1.15, 1])
    with center:
        st.write("")
        st.write("")
        with st.container(key="login"):
            brand()
            st.markdown('<div class="eyebrow">Staff workspace</div>', unsafe_allow_html=True)
            st.subheader("Welcome back")
            st.caption("Sign in to manage your college day.")
            with st.form("staff_login"):
                role = st.radio("Sign in as", ["Teacher", "Admin"], horizontal=True)
                identifier = st.text_input("Employee ID / username", placeholder="T001 or admin")
                password = st.text_input("Password", type="password", placeholder="Enter your password")
                submitted = st.form_submit_button("Sign in →", type="primary", width="stretch")
            if submitted:
                user = login(db, role, identifier, password)
                if user:
                    st.session_state["user"] = user
                    st.rerun()
                st.error("The ID, password, or selected role does not match. Please try again.")
            with st.expander("Demo accounts"):
                st.write("**Teacher:** `T001` / `demo123`")
                st.write("**Admin:** `admin` / `admin123`")
            st.caption("Fictional college data · Student sign-in is available in the React app.")


def admin_dashboard(db):
    title("Your college, at a glance", "A clear picture of attendance and the students who may need support.")
    batches = sorted(db.students.distinct("batch"))
    selected = st.selectbox("Batch", ["All batches"] + batches, key="dashboard_batch")
    data = dashboard_data(db, None if selected == "All batches" else selected)
    summary = data["summary"]
    cols = st.columns(3)
    cols[0].metric("Total students", len(data["students"]))
    cols[1].metric("Overall attendance", f'{summary["percentage"]:.1f}%')
    cols[2].metric("Students below 75%", len(data["at_risk"]))
    st.caption(f'{summary["present"]:,} present / {summary["total"]:,} recorded student classes · Present ÷ (Present + Absent). Unmarked classes and no lectures are excluded.')
    if not data["students"]:
        empty("No students are enrolled in this batch yet. Run the demo seed script to get started.")
        return
    if not summary["total"]:
        empty("No attendance has been recorded yet. Teachers can begin on the Mark Attendance page.")
    charts = st.columns(2)
    for col, heading, rows, axis in [(charts[0], "Attendance by batch", data["by_batch"], "Batch"),
                                     (charts[1], "Attendance by subject", data["by_subject"], "Subject")]:
        with col:
            st.subheader(heading)
            recorded = [row for row in rows if row["Recorded classes"]]
            if not recorded:
                empty("A chart will appear after attendance is recorded.")
                continue
            fig = px.bar(pd.DataFrame(recorded), x=axis, y="Attendance %", text="Attendance %",
                         color_discrete_sequence=["#7161ef"], hover_data=["Recorded classes"])
            fig.add_hline(y=75, line_dash="dot", line_color="#d97706", annotation_text="75% target")
            fig.update_layout(height=330, paper_bgcolor="rgba(0,0,0,0)", plot_bgcolor="rgba(0,0,0,0)",
                              margin=dict(l=10, r=10, t=25, b=10), yaxis_range=[0, 105],
                              xaxis_title=None, yaxis_title=None, font_color="#6e7787")
            fig.update_traces(texttemplate="%{y:.1f}%", textposition="outside", marker_cornerradius=6)
            st.plotly_chart(fig, width="stretch")
    st.subheader("Students who need a check-in")
    st.caption("Only students with recorded classes and attendance below 75% appear here.")
    if data["at_risk"]:
        risk = pd.DataFrame(data["at_risk"]).sort_values("Attendance %")
        st.dataframe(risk, hide_index=True, width="stretch",
                     column_config={"Attendance %": st.column_config.ProgressColumn(min_value=0, max_value=100, format="%.1f%%")})
    else:
        st.success("No students are below 75% attendance in this selection.")


def admin_students(db):
    title("Student directory", "Find student records and academic details in one place.")
    search = st.text_input("Search students", placeholder="Search by name, admission no., roll no., enrollment ID, batch or section")
    students = list(db.students.find({}, {"passwordHash": 0}).sort("admissionNo", 1))
    if search.strip():
        needle = search.strip().lower()
        fields = ["name", "admissionNo", "rollNo", "enrollmentId", "batch", "section"]
        students = [student for student in students if any(needle in str(student.get(field, "")).lower() for field in fields)]
    st.caption(f"{len(students)} student{'s' if len(students) != 1 else ''}")
    if not students:
        empty("No students match your search. Try a different name or student identifier.")
        return
    rows = [{"Admission no.": s.get("admissionNo"), "Name": s.get("name"), "Roll no.": s.get("rollNo"),
             "Enrollment ID": s.get("enrollmentId"), "Batch": s.get("batch"), "Section": s.get("section"),
             "Year": s.get("year"), "Email": s.get("email"), "Mobile": s.get("mobile")} for s in students]
    st.dataframe(pd.DataFrame(rows), hide_index=True, width="stretch")


def timetable_rows(db):
    subjects = {s["_id"]: s["name"] for s in db.subjects.find()}
    teachers = {t["_id"]: t["name"] for t in db.teachers.find()}
    slots = list(db.timetableslots.find())
    order = {day: i for i, day in enumerate(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"])}
    slots.sort(key=lambda slot: (slot["batch"], slot["section"], order.get(slot["day"], 7), slot["period"]))
    rows = [{"Batch": s["batch"], "Section": s["section"], "Day": s["day"], "Period": s["period"],
             "Subject": subjects.get(s["subject"], "Unknown subject"), "Teacher": teachers.get(s["teacher"], "Unknown teacher"),
             "Time": f'{s["startTime"]}–{s["endTime"]}', "Room": s.get("room", "—")} for s in slots]
    return slots, rows


def admin_timetable(db):
    title("Timetable", "Keep weekly classes, rooms and teaching assignments up to date.")
    slots, rows = timetable_rows(db)
    batches = sorted(db.students.distinct("batch"))
    batch_filter = st.selectbox("View batch", ["All batches"] + batches)
    selected_rows = [row for row in rows if batch_filter == "All batches" or row["Batch"] == batch_filter]
    if selected_rows:
        st.dataframe(pd.DataFrame(selected_rows), hide_index=True, width="stretch")
    else:
        empty("There are no timetable slots in this selection. Add a class below.")
    with st.expander("Add a timetable slot"):
        subjects = list(db.subjects.find().sort("name", 1))
        if not batches or not subjects:
            empty("Add students and subjects through the seed script before scheduling classes.")
        else:
            subject_id = st.selectbox("Subject", [s["_id"] for s in subjects], format_func=lambda x: next(s["name"] for s in subjects if s["_id"] == x), key="slot_subject")
            teachers = list(db.teachers.find({"subjects": subject_id}).sort("name", 1))
            if not teachers:
                empty("No teacher is assigned to this subject yet.")
            else:
                with st.form("add_slot"):
                    c1, c2, c3 = st.columns(3)
                    batch = c1.selectbox("Batch", batches)
                    section = c2.selectbox("Section", sorted(db.students.distinct("section")))
                    day = c3.selectbox("Day", ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"])
                    c4, c5 = st.columns(2)
                    period = c4.number_input("Period", min_value=1, max_value=12, step=1)
                    teacher_id = c5.selectbox("Teacher", [t["_id"] for t in teachers], format_func=lambda x: next(t["name"] for t in teachers if t["_id"] == x))
                    c6, c7 = st.columns(2)
                    start = c6.time_input("Start time", value=datetime.strptime("09:00", "%H:%M").time())
                    end = c7.time_input("End time", value=datetime.strptime("10:00", "%H:%M").time())
                    room = st.text_input("Room", placeholder="e.g. A-204", max_chars=40)
                    save = st.form_submit_button("Add slot", type="primary")
                if save:
                    if start >= end:
                        st.error("End time must be after start time.")
                    elif not room.strip():
                        st.error("Enter a room before adding this slot.")
                    elif not db.students.find_one({"batch": batch, "section": section}):
                        st.error("There are no students in this batch and section.")
                    else:
                        start_text, end_text = start.strftime("%H:%M"), end.strftime("%H:%M")
                        day_slots = list(db.timetableslots.find({"day": day}))
                        conflict = any((s["batch"] == batch and s["section"] == section and s["period"] == period)
                                       or (s["startTime"] < end_text and s["endTime"] > start_text
                                           and ((s["batch"] == batch and s["section"] == section) or s["teacher"] == teacher_id or s.get("room") == room.strip()))
                                       for s in day_slots)
                        if conflict:
                            st.error("This slot overlaps a class, teacher or room booking. Choose a different time or assignment.")
                        else:
                            db.timetableslots.insert_one({"batch": batch, "section": section, "day": day,
                                "period": int(period), "subject": subject_id, "teacher": teacher_id,
                                "startTime": start_text, "endTime": end_text, "room": room.strip()})
                            flash("Timetable slot added. Students can see the updated schedule.")
    with st.expander("Delete a timetable slot"):
        visible_slots = [s for s in slots if batch_filter == "All batches" or s["batch"] == batch_filter]
        if not visible_slots:
            empty("No slots are available to delete.")
        else:
            labels = {str(s["_id"]): f'{s["batch"]} · {s["section"]} · {s["day"]} · Period {s["period"]} · {s["startTime"]}' for s in visible_slots}
            selected = st.selectbox("Slot to delete", list(labels), format_func=labels.get)
            confirmed = st.checkbox("I have reviewed this slot and want to delete it.", key=f"confirm_slot_delete_{selected}")
            if st.button("Delete slot", disabled=not confirmed):
                db.timetableslots.delete_one({"_id": ObjectId(selected)})
                flash("Timetable slot deleted.")


def admin_calendar(db):
    title("Academic calendar", "Plan holidays, college events and examinations.")
    entries = list(db.calendarentries.find().sort("date", 1))
    if entries:
        st.dataframe(pd.DataFrame([{"Date": e["date"].strftime("%d %b %Y"), "Type": e["type"].title(), "Title": e["title"]} for e in entries]), hide_index=True, width="stretch")
    else:
        empty("No calendar dates have been added yet. Add the first date below.")
    with st.expander("Add a calendar entry"):
        with st.form("add_calendar"):
            name = st.text_input("Title", max_chars=160)
            cols = st.columns(2)
            kind = cols[0].selectbox("Type", ["holiday", "event", "exam"])
            chosen_date = cols[1].date_input("Date", value=today())
            save = st.form_submit_button("Add entry", type="primary")
        if save:
            if not name.strip():
                st.error("Enter a title for this calendar entry.")
            else:
                db.calendarentries.insert_one({"title": name.strip(), "type": kind, "date": day_start(chosen_date)})
                flash("Calendar entry added.")
    if entries:
        with st.expander("Delete a calendar entry"):
            labels = {str(e["_id"]): f'{e["date"].strftime("%d %b %Y")} · {e["title"]}' for e in entries}
            selected = st.selectbox("Entry to delete", list(labels), format_func=labels.get)
            confirm = st.checkbox("Delete this calendar entry", key=f"confirm_calendar_delete_{selected}")
            if st.button("Delete entry", disabled=not confirm):
                db.calendarentries.delete_one({"_id": ObjectId(selected)})
                flash("Calendar entry deleted.")


def admin_circulars(db):
    title("Circulars & updates", "Share the latest college circulars, news and events.")
    entries = list(db.circulars.find().sort("date", -1))
    if not entries:
        empty("There are no announcements yet. Publish the first update below.")
    for entry in entries:
        with st.expander(f'{entry["type"].title()} · {entry["title"]}'):
            st.caption(entry["date"].strftime("%d %b %Y"))
            st.write(entry["body"])
    with st.expander("Publish an update"):
        with st.form("add_circular"):
            heading = st.text_input("Title", max_chars=160)
            cols = st.columns(2)
            kind = cols[0].selectbox("Category", ["circular", "news", "event"])
            chosen_date = cols[1].date_input("Publication date", value=today())
            body = st.text_area("Message", height=150, max_chars=5000)
            save = st.form_submit_button("Publish update", type="primary")
        if save:
            if not heading.strip() or not body.strip():
                st.error("Enter a title and message before publishing.")
            else:
                db.circulars.insert_one({"title": heading.strip(), "type": kind, "body": body.strip(), "date": day_start(chosen_date)})
                flash("Update published. Students can now read it in their portal.")
    if entries:
        with st.expander("Delete an update"):
            labels = {str(e["_id"]): e["title"] for e in entries}
            selected = st.selectbox("Update to delete", list(labels), format_func=labels.get)
            confirm = st.checkbox("Delete this update", key=f"confirm_circular_delete_{selected}")
            if st.button("Delete update", disabled=not confirm):
                db.circulars.delete_one({"_id": ObjectId(selected)})
                flash("Update deleted.")


def admin_institute(db):
    title("College contact", "Manage the contact details that students see in their portal.")
    institute = db.institutes.find_one() or {}
    changed = form_data_changed("institute", None, institute)
    if not institute:
        empty("No college contact record exists yet. Complete this form to create one.")
    with st.form("institute_form"):
        name = st.text_input("College name", value=institute.get("name", ""), max_chars=160)
        cols = st.columns(2)
        phone = cols[0].text_input("Phone", value=institute.get("phone", ""), max_chars=40)
        email = cols[1].text_input("Email", value=institute.get("email", ""), max_chars=160)
        address = st.text_area("Address", value=institute.get("address", ""), max_chars=500)
        website = st.text_input("Website", value=institute.get("website", ""), placeholder="https://college.example", max_chars=300)
        save = st.form_submit_button("Save contact details", type="primary")
    if save and changed:
        st.error("Contact details changed while this form was open. Review the current details and save again.")
    elif save:
        if not all(v.strip() for v in [name, phone, email, address]):
            st.error("Complete the college name, phone, email and address.")
        elif "@" not in email or "." not in email.rsplit("@", 1)[-1]:
            st.error("Enter a valid email address.")
        elif website and not website.startswith(("http://", "https://")):
            st.error("Use a complete http:// or https:// website address.")
        else:
            db.institutes.update_one({"_id": institute["_id"]} if institute else {}, {"$set": {
                "name": name.strip(), "phone": phone.strip(), "email": email.strip(),
                "address": address.strip(), "website": website.strip()}}, upsert=True)
            flash("College contact details saved.")


def teacher_selection(db, user, prefix, include_section):
    _, subjects, slots = teacher_assignments(db, user["id"])
    available = [s for s in subjects if any(slot["subject"] == s["_id"] for slot in slots)]
    if not available:
        empty("You have no scheduled class assignments yet. Contact your administrator to set up the timetable.")
        return None
    columns = st.columns(3 if include_section else 2)
    labels = {s["_id"]: f'{s["name"]} ({s["code"]})' for s in available}
    subject = columns[0].selectbox("Subject", list(labels), format_func=labels.get, key=f"{prefix}_subject")
    batches = sorted({slot["batch"] for slot in slots if slot["subject"] == subject})
    batch = columns[1].selectbox("Batch", batches, key=f"{prefix}_batch")
    section = None
    if include_section:
        sections = sorted({slot["section"] for slot in slots if slot["subject"] == subject and slot["batch"] == batch})
        section = columns[2].selectbox("Section", sections, key=f"{prefix}_section")
    students = assigned_students(db, user["id"], subject, batch, section)
    if not students:
        empty("No students are enrolled in this assigned class yet.")
        return None
    return subject, batch, section, students


def teacher_attendance(db, user):
    title("Mark attendance", "A small daily check-in that keeps every student's progress accurate.")
    selection = teacher_selection(db, user, "attendance", include_section=True)
    if not selection:
        return
    subject, batch, section, students = selection
    chosen_date = st.date_input("Attendance date", value=today(), max_value=today())
    previous = {str(r["student"]): r["status"] for r in db.attendancerecords.find({
        "student": {"$in": [s["_id"] for s in students]}, "subject": subject, "date": day_start(chosen_date)})}
    if previous:
        st.info("This class has saved attendance for this date. Saving updates the same records without duplicating them.")
    st.caption(f"{len(students)} students · New entries default to Present. Review every row before saving.")
    rows = [{"student": str(s["_id"]), "Roll no.": s["rollNo"], "Student": s["name"],
             "Status": previous.get(str(s["_id"])) if previous.get(str(s["_id"])) in {"Present", "Absent"} else "Present"} for s in students]
    changed = form_data_changed("attendance", (subject, batch, section, chosen_date), rows)
    with st.form(f"attendance_form_{subject}_{batch}_{section}_{chosen_date}"):
        edited = st.data_editor(pd.DataFrame(rows), hide_index=True, width="stretch",
            disabled=["student", "Roll no.", "Student"], num_rows="fixed",
            column_config={"student": None, "Status": st.column_config.SelectboxColumn(options=["Present", "Absent"], required=True)})
        save = st.form_submit_button("Save attendance", type="primary")
    if save and changed:
        st.error("Attendance changed while this form was open. Review the current records and save again.")
    elif save:
        try:
            count = save_attendance(db, user["id"], subject, batch, section, chosen_date,
                                    [{"student": row["student"], "status": row["Status"]} for row in edited.to_dict("records")])
            flash(f"Attendance saved for {count} students. Student dashboards use the updated records immediately.")
        except ValueError as exc:
            st.error(str(exc))


def teacher_marks(db, user):
    title("Enter marks", "Record examination results for the subjects and classes you teach.")
    selection = teacher_selection(db, user, "marks", include_section=False)
    if not selection:
        return
    subject, batch, _, students = selection
    cols = st.columns(2)
    exam_choice = cols[0].selectbox("Examination", ["Unit Test 1", "Mid Sem", "End Sem", "Other"])
    exam = st.text_input("Examination name", max_chars=100).strip() if exam_choice == "Other" else exam_choice
    existing = {str(mark["student"]): mark for mark in db.marks.find({"student": {"$in": [s["_id"] for s in students]}, "subject": subject, "exam": exam})}
    existing_max = next(iter(existing.values()))["max"] if existing else 50
    maximum = cols[1].number_input("Maximum marks", min_value=1.0, max_value=1000.0,
                                    value=float(existing_max), step=1.0, key=f"max_{subject}_{batch}_{exam}_{existing_max}")
    st.caption("Blank scores are skipped. Saving an existing student, subject and examination updates that result.")
    rows = [{"student": str(s["_id"]), "Roll no.": s["rollNo"], "Student": s["name"], "Section": s["section"],
             "Obtained": float(existing[str(s["_id"])]["obtained"]) if str(s["_id"]) in existing else None} for s in students]
    changed = form_data_changed("marks", (subject, batch, exam), (rows, existing))
    frame = pd.DataFrame(rows)
    frame["Obtained"] = pd.to_numeric(frame["Obtained"], errors="coerce")
    with st.form(f"marks_form_{subject}_{batch}_{exam}"):
        edited = st.data_editor(frame, hide_index=True, width="stretch",
            disabled=["student", "Roll no.", "Student", "Section"], num_rows="fixed",
            column_config={"student": None, "Obtained": st.column_config.NumberColumn(min_value=0.0, max_value=float(maximum), step=0.5, format="%.1f")})
        save = st.form_submit_button("Save marks", type="primary")
    if save and changed:
        st.error("Marks changed while this form was open. Review the current results and save again.")
    elif save:
        try:
            count = save_marks(db, user["id"], subject, batch, exam, maximum,
                               [{"student": row["student"], "obtained": row["Obtained"]} for row in edited.to_dict("records")])
            flash(f"{count} examination results saved.")
        except ValueError as exc:
            st.error(str(exc))


def teacher_syllabus(db, user):
    title("Subject syllabus", "Give students a clear guide to the topics and resources for your subjects.")
    _, subjects, _ = teacher_assignments(db, user["id"])
    if not subjects:
        empty("No subjects are assigned to you yet. Contact your administrator.")
        return
    labels = {s["_id"]: f'{s["name"]} ({s["code"]})' for s in subjects}
    subject = st.selectbox("Subject", list(labels), format_func=labels.get)
    existing = db.syllabuses.find_one({"subject": subject}) or {}
    changed = form_data_changed("syllabus", subject, existing)
    if not existing:
        empty("This subject has no syllabus yet. Add a title and topics below.")
    with st.form(f"syllabus_{subject}"):
        heading = st.text_input("Syllabus title", value=existing.get("title", ""), max_chars=180)
        topics_text = st.text_area("Topics · one per line", value="\n".join(existing.get("topics", [])), height=230, max_chars=10000)
        link = st.text_input("Resource link (optional)", value=existing.get("link", ""), placeholder="https://…", max_chars=500)
        save = st.form_submit_button("Save syllabus", type="primary")
    if save and changed:
        st.error("The syllabus changed while this form was open. Review the current outline and save again.")
    elif save:
        try:
            save_syllabus(db, user["id"], subject, heading, [line.strip() for line in topics_text.splitlines() if line.strip()], link)
            flash("Syllabus saved. Students can now see the updated topics.")
        except ValueError as exc:
            st.error(str(exc))


def main():
    try:
        db = database()
        user = st.session_state.get("user")
        if not user:
            login_screen(db)
            return
        collection = db.teachers if user["role"] == "Teacher" else db.admins
        if not collection.find_one({"_id": ObjectId(user["id"])}, {"_id": 1}):
            st.session_state.clear()
            st.rerun()
        with st.sidebar:
            brand()
            st.caption("COLLEGE ERP · STAFF WORKSPACE")
            st.divider()
            st.write(f'**{user["name"]}**')
            st.caption(f'{user["role"]} · {today().strftime("%d %b %Y")}')
            st.markdown('<div class="eyebrow">Workspace</div>', unsafe_allow_html=True)
            pages = ["Mark Attendance", "Enter Marks", "Syllabus"] if user["role"] == "Teacher" else ["Dashboard", "Students", "Timetable", "Calendar", "Circulars", "Institute"]
            page = st.radio("Navigation", pages, label_visibility="collapsed")
            st.divider()
            st.caption("One campus. A clearer college day.")
            if st.button("Sign out", width="stretch"):
                st.session_state.clear()
                st.rerun()
        if "flash" in st.session_state:
            st.success(st.session_state.pop("flash"))
        if user["role"] == "Teacher":
            {"Mark Attendance": teacher_attendance, "Enter Marks": teacher_marks,
             "Syllabus": teacher_syllabus}[page](db, user)
        else:
            {"Dashboard": admin_dashboard, "Students": admin_students, "Timetable": admin_timetable,
             "Calendar": admin_calendar, "Circulars": admin_circulars, "Institute": admin_institute}[page](db)
    except PyMongoError:
        st.error("The college database is unavailable. Start MongoDB, check MONGO_URI in staff/.env, and run the server seed script before retrying.")
        st.caption("Your data has not been replaced with sample records.")
        if st.button("Retry database connection"):
            database.clear()
            st.rerun()
    except ValueError as exc:
        st.error(str(exc))


main()
