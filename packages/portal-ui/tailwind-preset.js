const semantic = (name) => `hsl(var(--${name}) / <alpha-value>)`;

export default {
  theme: {
    extend: {
      colors: {
        background: semantic("background"),
        foreground: semantic("foreground"),
        card: semantic("card"),
        primary: semantic("primary"),
        "primary-foreground": semantic("primary-foreground"),
        muted: semantic("muted"),
        "muted-foreground": semantic("muted-foreground"),
        border: semantic("border"),
        ring: semantic("ring"),
        destructive: semantic("destructive"),
      },
      fontFamily: {
        sans: ['"Geist Variable"', "ui-sans-serif", "system-ui", "sans-serif"],
      },
    },
  },
};
