import type { Page } from "@playwright/test";
import { test, expect } from "../fixtures.js";

async function createPageFromTree(page: Page, title: string) {
  await page.getByRole("button", { name: "New", exact: true }).click();
  await page.getByRole("menuitem", { name: "Page", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "Create page" });
  await dialog.getByRole("textbox", { name: "Page title" }).fill(title);
  await dialog.getByRole("button", { name: "Review", exact: true }).click();
  await dialog.getByRole("button", {
    name: "Create with these settings",
    exact: true
  }).click();
}

test("UT-060-029: creating a page opens its focused editor and saves the body", async ({
  page,
  server
}) => {
  await page.goto(`${server}/en/pages/topic/`, { waitUntil: "networkidle" });
  await createPageFromTree(page, "Created page");

  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
  const body = page.getByRole("textbox", { name: "Body 1", exact: true });
  await expect(body).toBeFocused();
  await body.fill("Created page body");
  await page.getByTestId("document-save").click();

  await expect(page.getByText("Created page body", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
});

test("UT-060-029: cancelling an untouched new page keeps the saved page", async ({
  page,
  server
}) => {
  await page.goto(`${server}/en/pages/topic/`, { waitUntil: "networkidle" });
  await createPageFromTree(page, "Cancelled page");

  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Page title", exact: true })).toHaveValue("Cancelled page");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Cancelled page", exact: true })).toBeVisible();

  await page.getByRole("treegrid").getByRole("row", { name: /Cancelled page/ }).click();
  await expect(page.getByRole("heading", { name: "Cancelled page", exact: true })).toBeVisible();
  const createdUrl = page.url();
  await page.goto(createdUrl, { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { name: "Cancelled page", exact: true })).toBeVisible();
});

test("UT-060-029: creating a page stays in read mode when editing is unavailable", async ({
  page,
  server
}) => {
  await page.route("**/api/v1/bootstrap*", async (route) => {
    const response = await route.fetch();
    const body = await response.json() as {
      data: { capabilities: { editing: boolean } };
    };
    body.data.capabilities.editing = false;
    await route.fulfill({ response, json: body });
  });

  await page.goto(`${server}/en/pages/topic/`, { waitUntil: "networkidle" });
  await createPageFromTree(page, "Read-only page");

  await expect(page.getByRole("heading", { name: "Read-only page", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
});
