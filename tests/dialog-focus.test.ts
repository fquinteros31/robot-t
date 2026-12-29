import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldYieldToExecutionReview } from '../src/useDialogFocus';

// Minimal Element stand-in: containment walks the parent chain, like Node.contains
// (which also returns true for the node itself).
class FakeElement {
  constructor(private parent?: FakeElement) {}
  contains(node: unknown): boolean {
    for (let current: unknown = node; current instanceof FakeElement; current = current.parent) {
      if (current === this) return true;
    }
    return false;
  }
}
const asElement = (node: FakeElement): Element => node as unknown as Element;

test('M20: the review dialog itself does not yield when data-execution-review is on its backdrop', () => {
  const backdrop = new FakeElement();
  const section = new FakeElement(backdrop);
  // Escape must reach the review dialog (cancel = "Volver"), not be yielded to itself.
  assert.equal(shouldYieldToExecutionReview(asElement(section), asElement(backdrop)), false);
});

test('M20: the review dialog does not yield when the attribute is on the dialog element itself', () => {
  const section = new FakeElement();
  assert.equal(shouldYieldToExecutionReview(asElement(section), asElement(section)), false);
});

test('M20: an unrelated underlying dialog still yields to the open review', () => {
  const form = new FakeElement();
  const backdrop = new FakeElement();
  const section = new FakeElement(backdrop);
  assert.equal(shouldYieldToExecutionReview(asElement(form), asElement(backdrop)), true);
  assert.equal(shouldYieldToExecutionReview(asElement(form), asElement(section)), true);
});

test('no review dialog open: nobody yields', () => {
  const form = new FakeElement();
  assert.equal(shouldYieldToExecutionReview(asElement(form), null), false);
});
