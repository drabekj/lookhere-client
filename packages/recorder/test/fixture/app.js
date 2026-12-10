const out = document.getElementById("out");

document.getElementById("load").addEventListener("click", async () => {
  const ok = await fetch("/api/ok").then((r) => r.json());
  const fail = await fetch("/api/fail").then((r) => r.status);
  out.textContent = `ok=${ok.ok} fail=${fail}`;
});

document.getElementById("crash").addEventListener("click", () => {
  throw new Error("fixture crash");
});

document.getElementById("spa").addEventListener("click", (e) => {
  e.preventDefault();
  history.pushState({}, "", "/page2");
  out.textContent = "page2";
});

console.log("fixture ready");
console.warn("fixture warn");
