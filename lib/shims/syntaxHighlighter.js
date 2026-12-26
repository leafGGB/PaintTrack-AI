"use client";

// Full `react-syntax-highlighter` pulls every Prism language + the highlight.js
// bundle (~470 modules) into the Studio dev graph. Register only common
// languages; unknown languages fall back to plain text via language="text".
import PrismLight from "react-syntax-highlighter/dist/esm/prism-light";
import bash from "react-syntax-highlighter/dist/esm/languages/prism/bash";
import c from "react-syntax-highlighter/dist/esm/languages/prism/c";
import cpp from "react-syntax-highlighter/dist/esm/languages/prism/cpp";
import css from "react-syntax-highlighter/dist/esm/languages/prism/css";
import diff from "react-syntax-highlighter/dist/esm/languages/prism/diff";
import docker from "react-syntax-highlighter/dist/esm/languages/prism/docker";
import go from "react-syntax-highlighter/dist/esm/languages/prism/go";
import graphql from "react-syntax-highlighter/dist/esm/languages/prism/graphql";
import http from "react-syntax-highlighter/dist/esm/languages/prism/http";
import java from "react-syntax-highlighter/dist/esm/languages/prism/java";
import javascript from "react-syntax-highlighter/dist/esm/languages/prism/javascript";
import json from "react-syntax-highlighter/dist/esm/languages/prism/json";
import jsx from "react-syntax-highlighter/dist/esm/languages/prism/jsx";
import kotlin from "react-syntax-highlighter/dist/esm/languages/prism/kotlin";
import makefile from "react-syntax-highlighter/dist/esm/languages/prism/makefile";
import markdown from "react-syntax-highlighter/dist/esm/languages/prism/markdown";
import markup from "react-syntax-highlighter/dist/esm/languages/prism/markup";
import php from "react-syntax-highlighter/dist/esm/languages/prism/php";
import powershell from "react-syntax-highlighter/dist/esm/languages/prism/powershell";
import python from "react-syntax-highlighter/dist/esm/languages/prism/python";
import ruby from "react-syntax-highlighter/dist/esm/languages/prism/ruby";
import rust from "react-syntax-highlighter/dist/esm/languages/prism/rust";
import scss from "react-syntax-highlighter/dist/esm/languages/prism/scss";
import sql from "react-syntax-highlighter/dist/esm/languages/prism/sql";
import swift from "react-syntax-highlighter/dist/esm/languages/prism/swift";
import tsx from "react-syntax-highlighter/dist/esm/languages/prism/tsx";
import typescript from "react-syntax-highlighter/dist/esm/languages/prism/typescript";
import yaml from "react-syntax-highlighter/dist/esm/languages/prism/yaml";

const LANGUAGES = [
  bash, c, cpp, css, diff, docker, go, graphql, http, java, javascript, json,
  jsx, kotlin, makefile, markdown, markup, php, powershell, python, ruby,
  rust, scss, sql, swift, tsx, typescript, yaml,
];

const SUPPORTED = new Set();
for (const language of LANGUAGES) {
  const name = language.displayName;
  if (!name) continue;
  SUPPORTED.add(name);
  PrismLight.registerLanguage(name, language);
}

const ALIASES = {
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  py: "python",
  yml: "yaml",
  html: "markup",
  xml: "markup",
  svg: "markup",
  md: "markdown",
  rs: "rust",
  golang: "go",
  "c++": "cpp",
  cc: "cpp",
  hpp: "cpp",
  cxx: "cpp",
  dockerfile: "docker",
  ps1: "powershell",
  rb: "ruby",
  kt: "kotlin",
  gql: "graphql",
  patch: "diff",
  mk: "makefile",
};

function normalizeLanguage(language) {
  if (typeof language !== "string") return "text";
  const requested = language.trim().toLowerCase();
  if (!requested) return "text";
  const resolved = ALIASES[requested] || requested;
  return SUPPORTED.has(resolved) ? resolved : "text";
}

// Matches the `mod.Prism` contract used by the dynamic import in design-agent.
export function Prism({ language, ...props }) {
  return <PrismLight language={normalizeLanguage(language)} {...props} />;
}

export default Prism;
