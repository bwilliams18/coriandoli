// Import this module for its side effects: it registers <confetti-burst> and
// turns on the data-confetti attribute.
//
//   import 'coriandoli/auto';
import { defineConfettiElement, enableDataConfetti } from './element';

if (typeof document !== 'undefined') {
  defineConfettiElement();
  enableDataConfetti();
}
