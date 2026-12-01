import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { NoticeBody } from "../NoticeBody";

afterEach(cleanup);

describe("NoticeBody", () => {
  it("renders bold, italic, bullets and https links as elements", () => {
    const { container } = render(<NoticeBody body={"Hello **bold** and *it*\n\n- one\n- two\n\nSee https://example.com/a."} />);
    expect(container.querySelector("strong")?.textContent).toBe("bold");
    expect(container.querySelector("em")?.textContent).toBe("it");
    expect(container.querySelectorAll("li")).toHaveLength(2);
    const a = container.querySelector("a")!;
    expect(a.getAttribute("href")).toBe("https://example.com/a");
    expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    expect(a.getAttribute("target")).toBe("_blank");
  });

  it("never turns HTML or javascript: links into elements", () => {
    const { container } = render(
      <NoticeBody body={'<script>alert(1)</script><img src=x onerror=alert(1)> [x](javascript:alert(1)) javascript:alert(2)'} />,
    );
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
  });
});
