import { test, expect } from "@playwright/test";
import { goalApp } from "./fixtures/goal-app";
import { goalModel } from "./fixtures/goal-model";
test("goal controls, questions and approvals in a conversation", async ({
  page,
}) => {
  const model = await goalModel();
  const app = await goalApp(model.endpoint.baseUrl);
  try {
    await page.goto(app.origin);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await button("New goal").click();
    const message = page.locator("#message");
    await expect(message).toHaveValue("/goal ");
    await message.fill("/goal Book a design review");
    await button("Send message").click();
    await expect(
      page.getByText("Click Start to track the design review."),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: /Design review.*draft/i }),
    ).toBeVisible();
    await button("Start").click();
    await button("Pause").click();
    await page.reload();
    await button("Resume").click();
    await button("Check now").click();
    await expect(
      page.getByText("Which day?", { exact: true }).last(),
    ).toBeVisible();
    await expect(message).toHaveAttribute("placeholder","Answer the question…");
    await message.fill("Tuesday");
    await button("Send answer").click();
    await button("Allow").click();
    await expect(
      page.getByText("Review confirmed.", { exact: true }),
    ).toBeVisible();
    await button("Check now").click();
    await expect(page.getByText("Checked 1 time, nothing new")).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      )
      .toBe(true);
    await button("Mark done").click();
    await expect(button("Reopen")).toBeVisible();
    await page.goto(app.origin + "/settings/goals");
    await expect(page.getByLabel("Unattended runs per day")).toHaveValue("48");
  } finally {
    await app.close();
    await model.close();
  }
});
