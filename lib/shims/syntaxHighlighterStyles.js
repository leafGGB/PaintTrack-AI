// Importing the prism styles barrel pulls all ~60 themes; design-agent only
// uses oneLight/oneDark, so resolve the two files directly.
import oneLight from "react-syntax-highlighter/dist/esm/styles/prism/one-light";
import oneDark from "react-syntax-highlighter/dist/esm/styles/prism/one-dark";

export { oneLight, oneDark };
