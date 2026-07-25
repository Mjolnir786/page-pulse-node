export default {
  testEnvironment: "node",
  transform: {},
  collectCoverageFrom: ["src/**/*.js"],
  coverageThreshold: {
    global: {
      lines: 80,
    },
  },
};
