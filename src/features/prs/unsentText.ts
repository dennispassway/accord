/** Kleinste stukje van `Document` dat nodig is: het project heeft geen jsdom. */
export interface TextFieldRoot {
  querySelectorAll(selector: string): ArrayLike<unknown>;
}

/** True als er in de inspector een tekstveld met tekst open staat. Van PR
 * wisselen hermount die velden en gooit de tekst weg; de velden leven in vier
 * componenten, dus een live DOM-check zoals isAnyMenuOverlayOpen. */
export function hasUnsentText(root: TextFieldRoot): boolean {
  const fields = Array.from(
    root.querySelectorAll(".inspector-sheet textarea"),
  ) as { value: string }[];
  return fields.some((field) => field.value.trim() !== "");
}
