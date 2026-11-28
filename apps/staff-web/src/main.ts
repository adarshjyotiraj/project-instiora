import { mountPortal } from "@instiora/portal-ui";
import type { PortalPage, PortalPageProps } from "@instiora/portal-ui";
import "@instiora/portal-ui/styles.css";
import { BookOpen, CalendarCheck, ClipboardList, LayoutDashboard, LibraryBig, ShieldCheck } from "lucide-react";
import { createElement } from "react";
import { Link } from "react-router-dom";
import { lazyStaffPage } from "./lazy-page";
import { linkButtonClass, PageHeader } from "./staff-layout";

const AdminOverview = lazyStaffPage(() => import("./admin-dashboard"));
const AdminAcademics = lazyStaffPage(() => import("./admin-academics"));
const AdminIdentity = lazyStaffPage(() => import("./admin-identity"));
const loadTeacher = () => import("./teacher");
const TeacherOverview = lazyStaffPage(async () => ({ default: (await loadTeacher()).TeacherOverview }));
const TeacherClasses = lazyStaffPage(async () => ({ default: (await loadTeacher()).TeacherClasses }));
const TeacherAttendance = lazyStaffPage(async () => ({ default: (await loadTeacher()).TeacherAttendance }));
const TeacherMarks = lazyStaffPage(async () => ({ default: (await loadTeacher()).TeacherMarks }));

function StaffOverview(props: PortalPageProps) {
  if (props.user.role === "teacher") return createElement(TeacherOverview, props);
  if (props.user.role === "admin") return createElement(AdminOverview, props);
  return createElement("div", { className: "grid gap-4" },
    createElement(PageHeader, { title: "Overview" }, `Welcome, ${props.user.displayName}. Open your profile or update your account settings.`),
    createElement(Link, { className: linkButtonClass, to: "/profile" }, "Profile & settings"),
  );
}

const pages: PortalPage[] = [
  { path: "", label: "Overview", icon: LayoutDashboard, Component: StaffOverview },
  { path: "classes", label: "Classes", icon: BookOpen, Component: TeacherClasses, roles: ["teacher"] },
  { path: "attendance", label: "Attendance", icon: CalendarCheck, Component: TeacherAttendance, roles: ["teacher"] },
  { path: "marks", label: "Marks", icon: ClipboardList, Component: TeacherMarks, roles: ["teacher"] },
  { path: "academics", label: "Academics", icon: LibraryBig, Component: AdminAcademics, roles: ["admin"] },
  { path: "identity", label: "Identity", icon: ShieldCheck, Component: AdminIdentity, roles: ["admin"] },
];

const container = document.getElementById("root");
if (!container) throw new Error("The portal root element is missing.");

mountPortal(container, {
  portal: "staff",
  basename: import.meta.env.BASE_URL,
  enableServiceWorker: import.meta.env.PROD,
  pages,
});
