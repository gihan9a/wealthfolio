import { api, createAccount, createActivity, getActivity, uniqueName } from "./api";
import { expect, test, type Page } from "./fixtures";
import { BASE_URL, gotoActivities, loginIfNeeded } from "./helpers";

/** Opens the edit sheet of the security listed under `name`, whose title is `symbol`. */
async function openEditor(page: Page, name: string, symbol: string) {
  await page.goto(`${BASE_URL}/settings/securities`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Securities" })).toBeVisible();
  const reset = page.getByRole("button", { name: "Reset", exact: true });
  const row = page.getByRole("row").filter({ hasText: name });
  await expect(reset.or(row).first()).toBeVisible({ timeout: 15000 });
  if (await reset.isVisible()) await reset.click();
  await expect(row).toBeVisible();
  const sheet = page.getByRole("dialog", { name: symbol, exact: true });
  // Initial query refreshes can remount the row and close its menu.
  await expect(async () => {
    if (await sheet.isVisible()) return;
    const edit = page.getByRole("menuitem", { name: "Edit", exact: true });
    if (!(await edit.isVisible())) {
      await row.getByRole("button", { name: "Open actions" }).click();
    }
    await edit.click({ timeout: 2000 });
  }).toPass({ timeout: 15000 });
  await expect(sheet).toBeVisible();
  return sheet;
}

test("asset exchange edits preserve identity or report conflicts explicitly", async ({ page }) => {
  test.setTimeout(180000);
  page.setDefaultTimeout(15000);
  await loginIfNeeded(page);

  const api = `${BASE_URL}/api/v1`;
  const symbol = `TESTMIC${Date.now().toString(36).toUpperCase()}`;
  const name = uniqueName("Exchange edit test");
  const assets = [];
  for (const mic of ["XNYS", "XNAS"]) {
    const response = await page.request.post(`${api}/assets`, {
      data: {
        kind: "INVESTMENT",
        name: `${name} ${mic}`,
        displayCode: symbol,
        instrumentSymbol: symbol,
        instrumentType: "EQUITY",
        instrumentExchangeMic: mic,
        quoteMode: "MANUAL",
        quoteCcy: "USD",
      },
    });
    expect(response.ok()).toBeTruthy();
    assets.push(await response.json());
  }
  const original = assets[0];
  // A case-only edit is stored verbatim, which is how a mixed-case symbol arises.
  const storedCode = `Testmic${symbol.slice("TESTMIC".length)}`;
  const recased = await page.request.put(`${api}/assets/profile/${original.id}`, {
    data: { name: `${name} XNYS`, displayCode: storedCode, notes: "", quoteMode: "MANUAL" },
  });
  expect(recased.ok()).toBeTruthy();
  const readOriginal = async () => {
    const response = await page.request.get(`${api}/assets`);
    expect(response.ok()).toBeTruthy();
    const current = await response.json();
    return current.find((asset: { id: string }) => asset.id === original.id);
  };
  await openEditor(page, `${name} XNYS`, storedCode);
  await page.getByPlaceholder("Add any context or links").fill("Saved notes");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await readOriginal()).toMatchObject({
    id: original.id,
    displayCode: storedCode,
    notes: "Saved notes",
    instrumentKey: `EQUITY:${symbol}@XNYS`,
    instrumentExchangeMic: "XNYS",
  });

  await openEditor(page, `${name} XNYS`, storedCode);
  await page.getByPlaceholder("Add any context or links").fill("Unsaved conflict notes");
  await page
    .getByRole("dialog", { name: storedCode, exact: true })
    .getByRole("combobox")
    .filter({ hasText: "(XNYS)" })
    .click();
  await page.getByPlaceholder("Search exchanges...").fill("XNAS");
  await page.getByRole("option", { name: /\(XNAS\)$/ }).click();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText(/Another asset already has this identity/)).toBeVisible();
  await expect(page.getByRole("dialog", { name: storedCode, exact: true })).toBeVisible();
  expect(await readOriginal()).toMatchObject({
    notes: "Saved notes",
    instrumentKey: `EQUITY:${symbol}@XNYS`,
    instrumentExchangeMic: "XNYS",
  });

  // An ISO-only venue needs no provider catalog entry to be selected and saved.
  await page
    .getByRole("dialog", { name: storedCode, exact: true })
    .getByRole("combobox")
    .filter({ hasText: "(XNAS)" })
    .click();
  await page.getByPlaceholder("Search exchanges...").fill("21XX");
  await page.getByRole("option", { name: /\(21XX\)$/ }).click();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await readOriginal()).toMatchObject({
    id: original.id,
    instrumentKey: `EQUITY:${symbol}@21XX`,
    instrumentExchangeMic: "21XX",
  });
});

// Intent: a user renames ACL.N to the symbol the Colombo Stock Exchange uses,
// sees it everywhere, and keeps the security's transactions and price history.
test("renaming a security keeps its records and refuses a taken symbol", async ({ page }) => {
  test.setTimeout(180000);
  page.setDefaultTimeout(15000);
  await loginIfNeeded(page);

  // Suffixed stems keep a rerun on the same database from meeting a taken symbol.
  const stem = `ACL${Date.now().toString(36).toUpperCase()}`;
  const [oldSymbol, cseSymbol, otherSymbol] = [`${stem}.N`, `${stem}.N0000`, `${stem}.X`];
  const name = uniqueName("ACL Cables PLC");
  const otherName = uniqueName("ACL Cables duplicate");
  const createSecurity = (securityName: string, symbol: string, mic?: string) =>
    api<{ id: string }>(page, "POST", "/assets", {
      kind: "INVESTMENT",
      name: securityName,
      displayCode: symbol,
      instrumentSymbol: symbol,
      instrumentType: "EQUITY",
      instrumentExchangeMic: mic,
      quoteMode: "MANUAL",
      quoteCcy: "LKR",
    });
  const security = await createSecurity(name, oldSymbol);
  const account = await createAccount(page, { name: uniqueName("CSE broker"), currency: "LKR" });
  const buy = await createActivity(page, {
    accountId: account.id,
    activityType: "BUY",
    activityDate: new Date().toISOString(),
    quantity: 100,
    unitPrice: 82.5,
    currency: "LKR",
    asset: { id: security.id },
  });
  const priceHistory = () =>
    api<{ timestamp: string; close: number }[]>(
      page,
      "GET",
      `/market-data/quotes/history?symbol=${security.id}`,
    );
  const storedSecurities = () => api<{ id: string; name: string }[]>(page, "GET", "/assets");
  const storedSecurity = async (id: string) =>
    (await storedSecurities()).find((asset) => asset.id === id);
  const idsNamed = async () =>
    (await storedSecurities()).filter((asset) => asset.name === name).map((asset) => asset.id);
  expect(await idsNamed()).toEqual([security.id]);
  const pricesBefore = await priceHistory();
  expect(pricesBefore.length).toBeGreaterThan(0);

  const pickColombo = async (sheet: Awaited<ReturnType<typeof openEditor>>) => {
    await sheet.getByRole("combobox", { name: "Exchange" }).click();
    await page.getByPlaceholder("Search exchanges...").fill("XCOL");
    await page.getByRole("option", { name: /\(XCOL\)$/ }).click();
  };
  const save = page.getByRole("button", { name: "Save changes", exact: true });

  let sheet = await openEditor(page, name, oldSymbol);
  await sheet.getByRole("textbox", { name: "Symbol" }).fill(cseSymbol.toLowerCase());
  await pickColombo(sheet);
  await save.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await idsNamed()).toEqual([security.id]);

  // Securities, Holdings and Activities all read the new symbol.
  const securityRow = page.getByRole("row").filter({ hasText: name });
  await expect(securityRow).toContainText(cseSymbol);

  expect(await storedSecurity(security.id)).toMatchObject({
    displayCode: cseSymbol,
    instrumentKey: `EQUITY:${cseSymbol}@XCOL`,
  });
  expect(await getActivity(page, buy.id)).toMatchObject({
    assetId: security.id,
    assetSymbol: cseSymbol,
    quantity: "100",
  });
  expect(await priceHistory()).toEqual(pricesBefore);

  await page.goto(`${BASE_URL}/holdings`, { waitUntil: "domcontentloaded" });
  await expect(page.getByText(cseSymbol, { exact: true }).first()).toBeVisible({
    timeout: 30000,
  });
  await gotoActivities(page);
  await expect(page.getByText(cseSymbol, { exact: true }).first()).toBeVisible();

  // A second security can't take the same symbol and exchange.
  const other = await createSecurity(otherName, otherSymbol);
  const otherBefore = await storedSecurity(other.id);
  const renamedBefore = await storedSecurity(security.id);
  sheet = await openEditor(page, otherName, otherSymbol);
  await sheet.getByRole("textbox", { name: "Symbol" }).fill(cseSymbol);
  await pickColombo(sheet);
  await save.click();
  await expect(page.getByText(/choose a different symbol or exchange/)).toBeVisible();
  await expect(sheet).toBeVisible();
  expect(await storedSecurity(other.id)).toEqual(otherBefore);
  expect(await storedSecurity(security.id)).toEqual(renamedBefore);
});

// Intent: a security already on Colombo needs only its symbol changed.
test("renaming only the symbol of a Colombo security rekeys it in place", async ({ page }) => {
  page.setDefaultTimeout(15000);
  await loginIfNeeded(page);

  const stem = `JKH${Date.now().toString(36).toUpperCase()}`;
  const name = uniqueName("John Keells Holdings PLC");
  const security = await api<{ id: string }>(page, "POST", "/assets", {
    kind: "INVESTMENT",
    name,
    displayCode: `${stem}.N`,
    instrumentSymbol: `${stem}.N`,
    instrumentType: "EQUITY",
    instrumentExchangeMic: "XCOL",
    quoteMode: "MANUAL",
    quoteCcy: "LKR",
  });

  const sheet = await openEditor(page, name, `${stem}.N`);
  await sheet.getByRole("textbox", { name: "Symbol" }).fill(`${stem}.N0000`);
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("row").filter({ hasText: name })).toContainText(`${stem}.N0000`);

  const stored = await api<{ id: string; name: string }[]>(page, "GET", "/assets");
  expect(stored.filter((asset) => asset.name === name)).toEqual([
    expect.objectContaining({
      id: security.id,
      displayCode: `${stem}.N0000`,
      instrumentKey: `EQUITY:${stem}.N0000@XCOL`,
    }),
  ]);
});
