# adds a record of when the wait ended and when the sleep note was in the page, to the jump tests (measuring branch only)
p = "web/e2e/now-skeleton.pw.ts"
s = open(p).read()
a = '      await page.reload();\n      // Three late answers'
assert s.count(a) == 1
probe = '''      page.on("console", (m) => m.text().startsWith("DBG") && console.log(`${m.text()} [${kind.name} ${width}${alert ? " alert" : ""}]`));
      await page.addInitScript(() => {
        let was = "";
        setInterval(() => {
          const month = document.querySelector('[data-testid="now-month"]');
          const s = `settling=${document.documentElement.hasAttribute("data-settling") ? 1 : 0} note=${document.body?.textContent?.includes("Not staying asleep") ? 1 : 0} card=${document.querySelector('[data-testid="now-skeleton"]') ? 0 : 1} month=${month && getComputedStyle(month).visibility !== "hidden" ? Math.round(month.getBoundingClientRect().top + window.scrollY) : "-"}`;
          if (s !== was) console.log(`DBG t=${Math.round(performance.now())} ${(was = s)}`);
        }, 25);
      });
'''
open(p, "w").write(s.replace(a, probe + a))
