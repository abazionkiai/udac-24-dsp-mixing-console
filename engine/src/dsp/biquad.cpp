#include "biquad.h"

#include <cmath>
#include <complex>

namespace udac {

BiquadCoeffs designBiquad(FilterType type, double freq, double q, double gainDb, double sr) {
  freq = clampv(freq, 1.0, sr / 2.0 - 1.0);
  q = std::max(q, 0.01);
  const double w0 = 2.0 * kPi * freq / sr;
  const double cw0 = std::cos(w0);
  const double sw0 = std::sin(w0);
  const double alpha = sw0 / (2.0 * q);
  const double A = std::pow(10.0, gainDb / 40.0);
  const double sqA2a = 2.0 * std::sqrt(A) * alpha;

  BiquadCoeffs c;
  switch (type) {
    case FilterType::Peaking:
      c.b0 = 1.0 + alpha * A;
      c.b1 = -2.0 * cw0;
      c.b2 = 1.0 - alpha * A;
      c.a1 = -2.0 * cw0;
      c.a2 = 1.0 - alpha / A;
      break;
    case FilterType::Lowpass:
      c.b0 = (1.0 - cw0) / 2.0;
      c.b1 = 1.0 - cw0;
      c.b2 = (1.0 - cw0) / 2.0;
      c.a1 = -2.0 * cw0;
      c.a2 = 1.0 - alpha;
      break;
    case FilterType::Highpass:
      c.b0 = (1.0 + cw0) / 2.0;
      c.b1 = -(1.0 + cw0);
      c.b2 = (1.0 + cw0) / 2.0;
      c.a1 = -2.0 * cw0;
      c.a2 = 1.0 - alpha;
      break;
    case FilterType::Lowshelf:
      // RBJ cookbook lowshelf. NOTE the a2 structure: a0 = (A+1) + (A-1)cw0
      // + 2sqrt(A)*alpha, and a2 = a0 with the ALPHA term negated —
      // (A+1) + (A-1)*cw0 - 2sqrt(A)*alpha. (Fix #5: the legacy parity port
      // carried the alpha term with the wrong sign in a2, which turned every
      // shelf into a broken resonant notch; the consistency-only reference
      // tests could not see it, so absolute shape gates were added.)
      c.b0 = A * ((A + 1.0) - (A - 1.0) * cw0 + sqA2a);
      c.b1 = 2.0 * A * ((A - 1.0) - (A + 1.0) * cw0);
      c.b2 = A * ((A + 1.0) - (A - 1.0) * cw0 - sqA2a);
      c.a1 = -2.0 * ((A - 1.0) + (A + 1.0) * cw0);
      c.a2 = (A + 1.0) + (A - 1.0) * cw0 - sqA2a;
      break;
    case FilterType::Highshelf:
      // RBJ cookbook highshelf: a0 = (A+1) - (A-1)*cw0 + 2sqrt(A)*alpha,
      // a2 = (A+1) - (A-1)*cw0 - 2sqrt(A)*alpha.
      c.b0 = A * ((A + 1.0) + (A - 1.0) * cw0 + sqA2a);
      c.b1 = -2.0 * A * ((A - 1.0) + (A + 1.0) * cw0);
      c.b2 = A * ((A + 1.0) + (A - 1.0) * cw0 - sqA2a);
      c.a1 = 2.0 * ((A - 1.0) - (A + 1.0) * cw0);
      c.a2 = (A + 1.0) - (A - 1.0) * cw0 - sqA2a;
      break;
    case FilterType::Notch:
      c.b0 = 1.0;
      c.b1 = -2.0 * cw0;
      c.b2 = 1.0;
      c.a1 = -2.0 * cw0;
      c.a2 = 1.0 - alpha;
      break;
    case FilterType::Allpass:
      c.b0 = 1.0 - alpha;
      c.b1 = -2.0 * cw0;
      c.b2 = 1.0 + alpha;
      c.a1 = -2.0 * cw0;
      c.a2 = 1.0 - alpha;
      break;
    case FilterType::Bandpass:
      // RBJ bandpass, constant 0 dB peak gain (unity at the centre).
      c.b0 = alpha;
      c.b1 = 0.0;
      c.b2 = -alpha;
      c.a1 = -2.0 * cw0;
      c.a2 = 1.0 - alpha;
      break;
  }
  // Normalize by a0.
  double a0 = 1.0;
  switch (type) {
    case FilterType::Peaking: a0 = 1.0 + alpha / A; break;
    case FilterType::Lowpass:
    case FilterType::Highpass:
    case FilterType::Notch:
    case FilterType::Allpass:
    case FilterType::Bandpass: a0 = 1.0 + alpha; break;
    case FilterType::Lowshelf: a0 = (A + 1.0) + (A - 1.0) * cw0 + sqA2a; break;
    case FilterType::Highshelf: a0 = (A + 1.0) - (A - 1.0) * cw0 + sqA2a; break;
  }
  c.b0 /= a0; c.b1 /= a0; c.b2 /= a0; c.a1 /= a0; c.a2 /= a0;
  return c;
}

LrSpec lrSpecForSlopeDb(int slopeDb) {
  LrSpec s;
  const double invR2 = 1.0 / std::sqrt(2.0);
  switch (slopeDb) {
    case 12:
      s.sections = 1;
      s.q[0] = 0.5;
      break;
    case 48:
      s.sections = 4;
      s.q[0] = 0.54119610;  // Butterworth 4th-order pole Qs (each twice)
      s.q[1] = 1.30656296;
      s.q[2] = 1.30656296;
      s.q[3] = 0.54119610;
      break;
    case 24:
    default:
      s.sections = 2;
      s.q[0] = invR2;
      s.q[1] = invR2;
      break;
  }
  return s;
}

double biquadMagnitudeAt(const BiquadCoeffs& c, double freq, double sr) {
  const double w = 2.0 * kPi * freq / sr;
  const double cw = std::cos(w), sw = std::sin(w);
  const std::complex<double> e1(cw, -sw);   // z^-1
  const std::complex<double> e2 = e1 * e1;  // z^-2
  std::complex<double> num = c.b0 + c.b1 * e1 + c.b2 * e2;
  std::complex<double> den = 1.0 + c.a1 * e1 + c.a2 * e2;
  return std::abs(num / den);
}

}  // namespace udac
