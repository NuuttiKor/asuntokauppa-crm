import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Router } from "./router";
import { StoreProvider } from "./store";
import { App } from "./App";
import "./styles.css";
import "./wide.css";
import "./structure.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Router>
      <StoreProvider>
        <App />
      </StoreProvider>
    </Router>
  </StrictMode>,
);
