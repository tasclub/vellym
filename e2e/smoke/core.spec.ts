import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { test, expect } from "../fixtures.js";

test("opens, edits and saves a core document @smoke", async ({ page, server, project }) => {
  await page.goto(server);
  await expect(page.getByRole("treegrid")).toBeVisible();
  // The fixture contains one document. Navigation must be exercised, not bypassed.
  await page.getByRole("treegrid").getByRole("row").first().click();
  const resizeHandle = page.getByRole("separator");
  const initialWidth = Number(await resizeHandle.getAttribute("aria-valuenow"));
  await resizeHandle.focus();
  await page.keyboard.press("ArrowRight");
  await expect(resizeHandle).toHaveAttribute("aria-valuenow", String(initialWidth + 12));
  await page.keyboard.press("ArrowLeft");
  await expect(resizeHandle).toHaveAttribute("aria-valuenow", String(initialWidth));
  const handleBox = await resizeHandle.boundingBox();
  expect(handleBox).not.toBeNull();
  const handleX = handleBox!.x + handleBox!.width / 2;
  const handleY = handleBox!.y + handleBox!.height / 2;
  await page.mouse.move(handleX, handleY);
  await page.mouse.down();
  await page.mouse.move(handleX + 24, handleY);
  await page.mouse.up();
  await expect(resizeHandle).toHaveAttribute("aria-valuenow", String(initialWidth + 24));
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.getByTestId("document-edit").click();
  // Title is first, the fixture's only body is second.
  await expect(page.getByRole("textbox")).toHaveCount(2);
  const body = page.getByRole("textbox").nth(1);
  await body.fill("Smoke round-trip marker");
  await page.getByTestId("document-save").click();
  await expect.poll(() => readFile(project.pageFile, "utf8")).toContain("Smoke round-trip marker");
});
