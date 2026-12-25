import { expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { ClientOnly } from "../dynamic";

it("ClientOnly renders what it wraps (the whole app sits inside it)", async () => {
  render(<ClientOnly><p>app</p></ClientOnly>);
  expect(await screen.findByText("app")).toBeInTheDocument();
});
