//! Beløb i kroner. Samme regel som web's `src/lib/money.ts` og
//! `tt_core::faktura::round_money`, her på `Decimal`.

use rust_decimal::{Decimal, RoundingStrategy};

/// Hele øre, en halv øre væk fra nul (`roundMoney`). `Decimal::round_dp`
/// runder i stedet en halv øre til nærmeste lige øre.
///
/// Som i web skæres tallet først til 15 betydende cifre, så timer, der ikke
/// går op (50 min = 0,8333…), ikke trækker en halv øre ned.
pub fn round_money(amount: Decimal) -> Decimal {
    let half_up = RoundingStrategy::MidpointAwayFromZero;
    amount
        .round_sf_with_strategy(15, half_up)
        .unwrap_or(amount)
        .round_dp_with_strategy(2, half_up)
}

/// En linjes beløb: antal × enhedspris i hele øre (`lineMoney`). Rund pr.
/// linje, og læg så sammen, så en sum er lig den faktura, den beskriver.
pub fn line_money(quantity: Decimal, unit_price: Decimal) -> Decimal {
    round_money(quantity * unit_price)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> Decimal {
        s.parse().unwrap()
    }

    #[test]
    fn en_halv_oere_rundes_vaek_fra_nul() {
        assert_eq!(line_money(d("0.25"), d("850.50")), d("212.63"));
        assert_eq!(line_money(d("0.25"), d("-850.50")), d("-212.63"));
        assert_eq!(round_money(d("1.005")), d("1.01"));
        assert_eq!(round_money(d("1.0049")), d("1.00"));
        assert_eq!(round_money(Decimal::ZERO), Decimal::ZERO);
    }

    #[test]
    fn timer_der_ikke_gaar_op_runder_som_i_web() {
        // 50 min × 850,53 kr. = 708,775 kr.
        let hours = d("50") / d("60");
        assert!(hours * d("850.53") < d("708.775"));
        assert_eq!(line_money(hours, d("850.53")), d("708.78"));
    }

    #[test]
    fn samme_regel_som_tt_core() {
        use rust_decimal::prelude::ToPrimitive;
        for hundredths in 0..=300 {
            for rate in ["850.50", "333.33", "99.99", "0.1", "1250"] {
                let amount = Decimal::new(hundredths, 2) * d(rate);
                let core = tt_core::faktura::round_money(amount.to_f64().unwrap());
                assert_eq!(round_money(amount).to_f64().unwrap(), core, "{amount}");
            }
        }
    }
}
