module.exports = {
  content: ["./index.html", "./staff.html"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Inter", "-apple-system", "BlinkMacSystemFont", "sans-serif"],
        mono: ["JetBrains Mono", "monospace"]
      },
      colors: {
        ink: {
          950: "#09090B", 900: "#18181B", 700: "#3F3F46",
          500: "#71717A", 300: "#D4D4D8", 200: "#E4E4E7",
          100: "#F4F4F5", 50: "#FAFAFA"
        }
      }
    }
  },
  plugins: []
};
