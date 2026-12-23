import assert from "node:assert/strict";
import { test } from "node:test";
import { isAmount } from "../shared/amount";

test("numbers and amounts in any currency sit right", () => {
  for (const value of [
    "880.5", "1,235.50", "-12", "12%", "5 km",
    "$880", "€880.50", "£880", "¥880", "880.50 ₹", "₩1,200", "R$1,235.50", "US$ 5", "880.50 kr", "kr. 1,235.50",
    "zł 12", "880.50 zł", "CHF 880.50", "SGD 12", "12 USD", "Rs. 500", "Fr. 12.50",
    "-CHF 12", "CHF -12", "(CHF 12)", " kr (1,235.50)", "£- 1,235.50 ", "€  1,235.50  ", "1\u202f235,50\u00a0€", "(1,236)",
  ])
    assert.ok(isAmount(value), value);
});

test("dates and ordinary text stay left", () => {
  for (const value of [
    "", " ", "Room 12", "CHF rates", "CHF", "£", "kr", "2027-05-01", "12.03.2027", "2027.03.12", "12/03/2027", "29 May",
    "May 29", "MAY 12", "5 pm", "12:00 PM", "29652:00", "SKU 123", "R12", "Q1 2027", "TOP 10", "Offer €5", "12 rooms", "#VALUE!",
  ])
    assert.ok(!isAmount(value), value);
});

test("long cell text is checked quickly", () => {
  const start = performance.now();
  for (const part of ["1", " ", "1 ", "1,", "(", "R$", "CHF ", "1.1"]) isAmount("1" + part.repeat(32767) + "!");
  assert.ok(performance.now() - start < 500);
});
