import { mountPortal } from "@instiora/portal-ui";
import "@instiora/portal-ui/styles.css";

const container = document.getElementById("root");
if (!container) throw new Error("The portal root element is missing.");

mountPortal(container, {
  portal: "student",
  basename: import.meta.env.BASE_URL,
  enableServiceWorker: import.meta.env.PROD,
});
