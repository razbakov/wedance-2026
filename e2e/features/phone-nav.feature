@smoke @tz:Europe/Berlin
Feature: The phone bar leads with My plan and your city

  On a phone the tab bar is My plan, your city, Explore and Me. A profile
  city that is one real city page is that tab, and it opens the city. My plan
  and the account menu stay in the desktop header. A plan opens on Today.

  Scenario: Open your city from the phone bar
    Given I am on a phone, signed in, and my city is Munich
    When I open the site
    Then the phone tab bar is My plan, Munich, Explore and Me
    And the header does not repeat My plan
    When I tap Munich in the phone tab bar
    Then I am on the Munich city page
    When I tap All cities
    Then I am on the cities directory

  Scenario: Open My plan on Today
    Given I am on a phone, signed in, and my city is Munich
    And I have a night in my plan this week
    When I open the site
    Then My plan opens on Today
    When I tap Week
    Then I see this week
