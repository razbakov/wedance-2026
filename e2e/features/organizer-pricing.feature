@smoke
Feature: Organizer listing and ticket fees

  Listing an event stays free. Ticket fees are on the pricing page.
  The organizers page no longer sells a yearly plan.

  Scenario: For organizers points at pricing
    Given I am on the home page
    When I follow "For organizers" in the footer
    Then I see "Ticket fees, in one place."
    And I do not see "One price for all your events"
    And I do not see "€199"
    And the page links to "/pricing"

  Scenario: Festivals list for free and point at ticket fees
    Given I am on the home page
    When I follow "Festivals" in the footer
    Then I see "List your event for free"
    And I do not see "Ticket it on us"
    And the page links to "/pricing"
