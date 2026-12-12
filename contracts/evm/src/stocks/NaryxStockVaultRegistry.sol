// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Ownable} from "openzeppelin-contracts/access/Ownable.sol";
import {Ownable2Step} from "openzeppelin-contracts/access/Ownable2Step.sol";
import {NaryxStockVault} from "./NaryxStockVault.sol";
import {StocksChain} from "./StocksChain.sol";

/// @notice One Earn vault per symbol, registered by the owner.
contract NaryxStockVaultRegistry is Ownable2Step {
    mapping(bytes32 symbol => NaryxStockVault) public vaultOf;
    bytes32[] private _symbols;

    error InvalidVault();

    event VaultRegistered(bytes32 indexed symbol, address indexed vault);

    constructor(address owner_) Ownable(owner_) {
        StocksChain.requireSupported();
    }

    function register(NaryxStockVault vault) external onlyOwner {
        bytes32 symbol = vault.symbol();
        if (address(vaultOf[symbol]) != address(0)) revert InvalidVault();
        vaultOf[symbol] = vault;
        _symbols.push(symbol);
        emit VaultRegistered(symbol, address(vault));
    }

    function symbols() external view returns (bytes32[] memory) {
        return _symbols;
    }
}
