import preset from "../../packages/portal-ui/tailwind-preset.js";

export default {
  content: {
    relative: true,
    files: ["./index.html", "./src/**/*.{ts,tsx}", "../../packages/portal-ui/src/**/*.{ts,tsx}"],
  },
  presets: [preset],
};
