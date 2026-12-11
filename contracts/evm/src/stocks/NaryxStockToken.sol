// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {ERC20} from "openzeppelin-contracts/token/ERC20/ERC20.sol";

/// @notice An 18-decimal test stock token. Only its issuer mints and burns.
contract NaryxStockToken is ERC20 {
    address public immutable issuer;
    bytes32 public immutable ticker;

    error UnauthorizedCaller();

    constructor(string memory name_, string memory symbol_, bytes32 ticker_) ERC20(name_, symbol_) {
        issuer = msg.sender;
        ticker = ticker_;
    }

    function mint(address to, uint256 amount) external {
        if (msg.sender != issuer) revert UnauthorizedCaller();
        _mint(to, amount);
    }

    function burn(address from, uint256 amount) external {
        if (msg.sender != issuer) revert UnauthorizedCaller();
        _burn(from, amount);
    }
}
