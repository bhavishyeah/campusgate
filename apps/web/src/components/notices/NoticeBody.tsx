import { Fragment } from "react";
import { tokenizeNoticeBody, type NoticeInlineToken } from "@campusgate/shared";

function Inline({ tokens }: { tokens: NoticeInlineToken[] }) {
  return (
    <>
      {tokens.map((t, i) => {
        switch (t.t) {
          case "bold":
            return <strong key={i}>{t.v}</strong>;
          case "italic":
            return <em key={i}>{t.v}</em>;
          case "link":
            return (
              <a key={i} href={t.href} target="_blank" rel="noopener noreferrer" className="text-primary-600 underline break-all">
                {t.v}
              </a>
            );
          case "br":
            return <br key={i} />;
          default:
            return <Fragment key={i}>{t.v}</Fragment>;
        }
      })}
    </>
  );
}

/** Renders a notice body from the shared token list. No HTML string is ever injected. */
export function NoticeBody({ body }: { body: string }) {
  const blocks = tokenizeNoticeBody(body);
  return (
    <div className="space-y-3 text-sm leading-relaxed text-gray-800 break-words">
      {blocks.map((b, i) =>
        b.t === "p" ? (
          <p key={i}>
            <Inline tokens={b.inline} />
          </p>
        ) : (
          <ul key={i} className="list-disc pl-5 space-y-1">
            {b.items.map((item, j) => (
              <li key={j}>
                <Inline tokens={item} />
              </li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}
