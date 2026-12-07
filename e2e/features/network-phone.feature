@smoke
Feature: The business network fits on a phone

  A long page name or a long contact used to widen /business/network past the
  screen, so the type badge and the hide button sat off to the right (RAZ-1105).

  Scenario: Long names stay on the phone screen
    Given I am on a phone, signed out
    And my network has a long page name and a long contact
    When I open Network
    Then the network page does not scroll sideways
    And the long contact's type sits beside the name
    And the hide button is on the screen
    When I filter the network to artists
    Then the long contact is still listed
    When I add someone to the network
    Then the network page does not scroll sideways
