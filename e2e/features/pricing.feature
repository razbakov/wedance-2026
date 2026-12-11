@smoke
Feature: Public pricing

  A visitor opens pricing from the footer, compares yearly billing and a role,
  and checks the ticket fee. Paid plans are a waitlist, not a checkout.

  Scenario: Compare plans from the footer
    Given I am on the home page
    When I open Pricing from the footer
    Then the pricing headline is "Tell your dance story for free."
    And the "Free" plan shows "€0"
    And the "Organizer Pro" plan shows "Coming soon"
    And the "Organizer Pro" waitlist emails hello@wedance.vip
    When I choose yearly billing
    Then the "Organizer Pro" plan shows "€190 a year"
    When I choose the "Venue & Studio" pricing role
    Then the "Venue & Studio" plan shows "Recommended"
    When I set the ticket price to "15"
    Then the standard ticket fee is "€0.70"
    And the Pro ticket fee is "€0.50"
    When I open the pricing question "Can I use WeDance for free?"
    Then I see the pricing answer "No card is needed"
